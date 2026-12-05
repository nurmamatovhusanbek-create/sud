import 'server-only'
import { distinctiveName, samePartyName } from '@/core/classify'
import { brandTerm, courtOfOrder, matchBrand, matchHead, matchOrginfo, sameNameGroup, partiesOfDetail, PARTY_ABSENT_RETRY_MS, PARTY_ERROR_RETRY_MS, PARTY_NAME_RETRY_MS, planOf, searchTerms, type NameMatch, type PartiesPlan, type PartyInput, type ResolvedParty } from '@/core/order-parties'
import { getDb } from '../db'
import { companyNameOf } from '../db-buckets'
import { readDetail, writeDetail } from '../case-store'
import { getCaseLean } from '../court-case'
import { searchOrganizations } from '../orginfo'
import { knownTins } from '../watch-store'
import { listPdfs } from './pdf-store'
import { createPartyJob, resolveFree, type CaseRef, type LookupResult } from './party-job'
import { caseState, readName, saveCase, sureStirOfFold, writeName } from './party-store'
import { readPartySettings } from './party-settings'
import { allOrders } from './store'
import { indexWithFiles } from './library-index'

/** The one parties job of this server (on `globalThis`: a route bundle and the presence route must see the same one). */
type Job = ReturnType<typeof createPartyJob>
const g = globalThis as unknown as { __sudPartyJob?: Job; __sudPartyKnown?: { at: number; list: Array<{ tin: string; name: string }> } }

/** our scraped companies and their names (a minute's memory: the job asks for every party) */
function knownCompanies(): Array<{ tin: string; name: string }> {
  const m = g.__sudPartyKnown
  if (m && Date.now() - m.at < 60_000) return m.list
  const list: Array<{ tin: string; name: string }> = []
  try {
    for (const tin of knownTins()) {
      const name = companyNameOf(tin)
      if (name) list.push({ tin, name })
    }
  } catch {
    /* no database yet: none known */
  }
  g.__sudPartyKnown = { at: Date.now(), list }
  return list
}

/** searches asked for one name at most (a page of results counts as one) */
const MAX_SEARCHES = 5
/** terms tried for one name at most, and result pages read for one term at most */
const MAX_TERMS = 3
const MAX_PAGES = 3
const PAGE_SIZE = 10

const isSameName = (name: string, a: { conf: string; candidates: string }): boolean => a.conf === 'ambiguous' && sameNameGroup(name, a.candidates.split('\n'))

const fromAnswer = (a: { tin: string; conf: string; orgName: string; candidates: string }): NameMatch =>
  a.tin && (a.conf === 'exact' || a.conf === 'partial' || a.conf === 'brand' || a.conf === 'liquidated' || a.conf === 'manual') ? { kind: 'found', tin: a.tin, conf: a.conf, orgName: a.orgName } : a.conf === 'ambiguous' ? { kind: 'ambiguous', candidates: a.candidates ? a.candidates.split('\n') : [] } : { kind: 'none' }

/** the answer for this name from an earlier search, when it still counts (found for good, or «none» asked less than two weeks ago); no request */
function cachedMatch(name: string): NameMatch | null {
  const fold = distinctiveName(name) || name.toLowerCase().slice(0, 100)
  const cached = readName(fold)
  if (cached && (cached.tin || Date.now() - cached.at < PARTY_NAME_RETRY_MS || isSameName(name, cached))) return fromAnswer(cached)
  // no answer remembered, but the same name already has ONE sure STIR in another case (the court gave it there): it is the same company, no request
  const sure = sureStirOfFold(fold)
  return sure ? { kind: 'found', tin: sure.tin, conf: 'exact', orgName: sure.orgName } : null
}

const freeDeps = () => {
  const mine = knownCompanies()
  return { known: (name: string) => mine.find((k) => samePartyName(name, k.name))?.tin ?? null, cached: cachedMatch }
}

/**
 * One case settled from what the app ALREADY holds, with no request: its court page is stored and every party is the court's STIR, a person, a company of ours or a name
 * asked before. Returns true when it was written. Anything that still needs a site is left for the job. Called after each download (when the person switched that on).
 */
export function settleFree(caseNumber: string, court: CaseRef['court']): boolean {
  try {
    const stored = readDetail(court, caseNumber)
    const parties = stored ? partiesOfDetail(stored.data) : []
    if (!parties.length) return false
    const deps = freeDeps()
    const out: ResolvedParty[] = []
    for (const [i, p] of parties.entries()) {
      const r = resolveFree(p, i, deps)
      if (!r) return false
      out.push(r)
    }
    saveCase(caseNumber, court, out, 'done', '')
    return true
  } catch {
    return false // a free pass that fails is just left to the job
  }
}

const tick = () => new Promise<void>((r) => setImmediate(r))

/** the cases still to do, counted and put in order of cost (free ones first, then those that only need orginfo, then those whose court page must be fetched) */
export async function planCases(refs: CaseRef[], due: (caseNumber: string) => boolean, lanes = 1): Promise<{ refs: CaseRef[]; plan: PartiesPlan }> {
  const todo = refs.filter((x) => due(x.caseNumber))
  const deps = freeDeps()
  const cases: Array<{ caseNumber: string; parties: PartyInput[] | null }> = []
  let n = 0
  for (const r of todo) {
    const stored = readDetail(r.court, r.caseNumber)
    const parties = stored ? partiesOfDetail(stored.data) : []
    cases.push({ caseNumber: r.caseNumber, parties: parties.length ? parties : null })
    if (++n % 500 === 0) await tick() // thousands of stored pages are read one by one: the server keeps answering meanwhile
  }
  const { order, plan } = planOf(cases, (p) => resolveFree(p, 0, deps) !== null, lanes)
  // `stored`: the page is in the database, so the job hands the case straight to the orginfo lanes (the court lane only reads the pages that are missing)
  return { refs: order.map((i) => ({ ...todo[i]!, stored: cases[i]!.parties !== null })), plan }
}

/** `direct`: after a worker failed, the retry may leave from this machine (only with ONE lane: with several, a failure goes to another worker, never to the operator's own address) */
export async function lookupName(name: string, direct: boolean): Promise<LookupResult> {
  const fold = distinctiveName(name) || name.toLowerCase().slice(0, 100)
  const cached = readName(fold)
  // a company found once is found for good; a name that gave nothing is asked again after two weeks; several companies of EXACTLY this name are never asked again (nothing a search can say settles them)
  if (cached && (cached.tin || Date.now() - cached.at < PARTY_NAME_RETRY_MS || isSameName(name, cached))) return { match: fromAnswer(cached), cached: true }
  try {
    let match: NameMatch = { kind: 'none' }
    let found = false // some search returned companies (none had this name)
    // the queries run from the most exact (the name up to its legal form) to the broadest (the quoted name alone), like a person narrowing the search by hand: the next is tried while nothing matched,
    // and stops at the first answer (a company, or several that cannot be told apart). At most three searches a name, so a name orginfo does not know costs little.
    const terms = searchTerms(name).slice(0, MAX_TERMS)
    let asked = 0
    const ask = async (term: string, page: number): Promise<Array<{ name: string; tin: string; active: boolean }>> => {
      if (asked++ > 0) await new Promise((r) => setTimeout(r, 2_000))
      return (await searchOrganizations(term, { direct, page })).map((h) => ({ name: h.name, tin: h.tin, active: h.active }))
    }
    for (const term of terms) {
      if (asked >= MAX_SEARCHES) break
      let hits = await ask(term, 1)
      match = matchOrginfo(name, hits)
      // a BRANCH is its head office's company: the search for the quoted name lists the head among the branches
      if (match.kind === 'none') match = matchHead(name, hits)
      // a FULL page with no match: a short name lists dozens of companies («GRAND MIR» → 90: «GRAND MIR AIR», «GRAND MIR BIZNES»…), ten a page, working ones first. The company with EXACTLY the name may be on
      // the next pages: they are read (three pages at most) before the next, different search
      // (also when the page gave only a PARTIAL match or several liquidated namesakes: the exact, working company is what is looked for)
      const exactFound = (m: NameMatch): boolean => m.kind === 'found' && m.conf === 'exact'
      for (let page = 2; !exactFound(match) && hits.length >= (page - 1) * PAGE_SIZE && hits.length > 0 && page <= MAX_PAGES && asked < MAX_SEARCHES; page++) {
        const more = await ask(term, page)
        if (more.length === 0) break
        hits = hits.concat(more)
        const next = matchOrginfo(name, hits)
        match = next.kind === 'none' ? matchHead(name, hits) : next
      }
      if (hits.length > 0) found = true
      if (match.kind !== 'none') break
    }
    // nothing at all for the full name (and for its other spelling): the brand word alone, decided only by `matchBrand` (one working company, never a branch)
    const brand = match.kind === 'none' && !found ? brandTerm(name) : null
    if (brand) {
      await new Promise((r) => setTimeout(r, 2_000))
      const hits = (await searchOrganizations(brand, { direct })).map((h) => ({ name: h.name, tin: h.tin, active: h.active }))
      match = matchBrand(name, hits)
    }
    writeName(fold, {
      name,
      tin: match.kind === 'found' ? match.tin : '',
      conf: match.kind === 'found' ? match.conf : match.kind === 'ambiguous' ? 'ambiguous' : 'none',
      orgName: match.kind === 'found' ? match.orgName : '',
      candidates: match.kind === 'ambiguous' ? match.candidates.join('\n') : '',
      at: Date.now(),
    })
    return { match, cached: false }
  } catch (e) {
    return { error: e instanceof Error ? e.message.slice(0, 150) : String(e) }
  }
}

/** every case of the stored orders (distinct), the downloaded ones first when the scope is «downloaded» only those */
export async function listCases(scope: 'downloaded' | 'all' | 'recheck'): Promise<CaseRef[]> {
  // «recheck»: only the cases «Aniqlanmaganlarni qayta tekshirish» marked (state `error`, time 0): their pages are stored, so the run costs orginfo searches
  if (scope === 'recheck') {
    return getDb().prepare("SELECT case_number, court FROM order_party_cases WHERE state = 'error' AND at = 0 ORDER BY case_number").all().map((r) => ({ caseNumber: String(r.case_number), court: String(r.court) as CaseRef['court'] }))
  }
  const first = new Map<string, { ref: CaseRef; downloaded: boolean }>()
  const ix = await indexWithFiles().catch(() => null)
  if (ix) {
    // the index lists the distinct cases (with «any of its files is downloaded») without handing over every order; a case counts under its FIRST order's court type, as below
    for (const [caseNumber, courtType, downloaded] of ix.casesList()) {
      const court = courtOfOrder(courtType)
      if (court) first.set(caseNumber, { ref: { caseNumber, court }, downloaded })
    }
  } else {
    const [orders, saved] = await Promise.all([allOrders(), listPdfs()])
    for (const o of orders) {
      const court = courtOfOrder(o.courtType)
      if (!court) continue
      const downloaded = !!o.pdfId && saved.has(o.pdfId.toLowerCase())
      const cur = first.get(o.caseNumber)
      if (!cur) first.set(o.caseNumber, { ref: { caseNumber: o.caseNumber, court }, downloaded })
      else if (downloaded) cur.downloaded = true
    }
  }
  const all = [...first.values()]
  const mine = all.filter((x) => x.downloaded)
  return (scope === 'downloaded' ? mine : [...mine, ...all.filter((x) => !x.downloaded)]).map((x) => x.ref)
}

/** is this case still to do (never looked at, or its retry time has come) */
export function dueCase(caseNumber: string): boolean {
  const s = caseState(caseNumber)
  if (!s) return true
  if (s.state === 'done') return false
  return Date.now() - s.at > (s.state === 'absent' ? PARTY_ABSENT_RETRY_MS : PARTY_ERROR_RETRY_MS)
}

/** what a run of this scope would cost, counted now (a local read: no site is asked) */
export async function partiesPlan(scope: 'downloaded' | 'all' | 'recheck'): Promise<PartiesPlan> {
  return (await planCases(await listCases(scope), dueCase, readPartySettings().lanes)).plan
}

export const partyJob = (): Job =>
  (g.__sudPartyJob ??= createPartyJob({
    // the cheapest first: cases settled from what the app holds, then those that only need orginfo, then those whose court page must be fetched
    list: async (scope) => (await planCases(await listCases(scope), dueCase)).refs,
    due: dueCase,
    detail: async (c) => {
      const stored = readDetail(c.court, c.caseNumber)
      const own = stored ? partiesOfDetail(stored.data) : []
      if (own.length) return { kind: 'found', parties: own, fromStore: true }
      const r = await getCaseLean(c.court, c.caseNumber)
      if (r.kind === 'found') {
        writeDetail(c.court, c.caseNumber, r.data)
        return { kind: 'found', parties: partiesOfDetail(r.data), fromStore: false }
      }
      return r.kind === 'absent' ? { kind: 'absent' } : { kind: 'error', message: r.message }
    },
    known: (name) => knownCompanies().find((k) => samePartyName(name, k.name))?.tin ?? null,
    lookup: (name) => lookupName(name, readPartySettings().lanes <= 1),
    lanes: () => readPartySettings().lanes,
    save: (c, parties, state, note) => saveCase(c.caseNumber, c.court, parties, state, note),
  }))

export const partyJobRunning = (): boolean => !!g.__sudPartyJob?.isRunning()
