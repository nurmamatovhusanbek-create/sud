import { distinctiveName } from '@/core/classify'
import {
  classifyParty,
  IDLE_PARTIES_STATE,
  PARTY_CASE_GAP_MS,
  PARTY_ORGINFO_GAP_MS,
  type NameMatch,
  type PartiesJobState,
  type PartyInput,
  type ResolvedParty,
} from '@/core/order-parties'

/**
 * THE PARTIES JOB: for each case of the stored orders, in the order of priority (downloaded orders first), read its parties from the court's case page (the stored page
 * when the app already has it: free) and find each company's STIR on orginfo (cached by name: the same defendant is in hundreds of cases). Pure orchestration over injected
 * functions, tested without a network; the real one is `party-job-real`. One at a time, paced like the other jobs (a case page every 1.2 s, an orginfo search every 4 s),
 * paused at once (the work done is in the database, so «continue» is simply «start again»: a case looked at is not looked at again), and it stops by itself after five
 * failures in a row (a site that is down is not asked a hundred more times).
 */

export type CaseRef = { caseNumber: string; court: 'economic' | 'civil' | 'administrative' | 'criminal' }

export type DetailResult = { kind: 'found'; parties: PartyInput[]; fromStore: boolean } | { kind: 'absent' } | { kind: 'error'; message: string }
export type LookupResult = { match: NameMatch; cached: boolean } | { error: string }

export interface PartyJobDeps {
  /** the cases of this scope, the first to do first (distinct) */
  list: (scope: PartiesJobState['scope']) => Promise<CaseRef[]>
  /** is this case still to do (never looked at, or its retry time has come) */
  due: (caseNumber: string) => boolean
  detail: (c: CaseRef, signal: AbortSignal) => Promise<DetailResult>
  /** the STIR of a scraped company of ours with this name, or null */
  known: (name: string) => string | null
  lookup: (name: string, signal: AbortSignal) => Promise<LookupResult>
  save: (c: CaseRef, parties: ResolvedParty[], state: 'done' | 'absent' | 'error', note: string) => void
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  now?: () => number
}

const MAX_FAILS_IN_ROW = 5

const rest = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })

const foldOf = (name: string): string => distinctiveName(name) || name.toLowerCase().slice(0, 100)

/**
 * A party settled WITHOUT a request, or null when a request is needed: the court gave its STIR, a person (never searched), a company of ours with this name,
 * and (when `cached` is given) a name that was asked before. The job uses the same rule for each party, so the free pass after a download and the job agree.
 */
export function resolveFree(p: PartyInput, idx: number, deps: { known: (name: string) => string | null; cached?: (name: string) => NameMatch | null }): ResolvedParty | null {
  const kind = classifyParty(p.name)
  const base: ResolvedParty = { ...p, idx, fold: foldOf(p.name), kind, tinSrc: '', conf: '', orgName: '' }
  if (p.tin) return { ...base, tinSrc: 'case', conf: 'given' }
  if (kind === 'person') return base
  const mine = deps.known(p.name)
  if (mine) return { ...base, tin: mine, tinSrc: 'known', conf: 'known' }
  const m = deps.cached?.(p.name)
  if (!m) return null
  if (m.kind === 'found') return { ...base, tin: m.tin, tinSrc: 'orginfo', conf: m.conf, orgName: m.orgName }
  return { ...base, conf: m.kind === 'ambiguous' ? 'ambiguous' : 'none' }
}

export function createPartyJob(deps: PartyJobDeps) {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? rest
  let st: PartiesJobState = { ...IDLE_PARTIES_STATE }
  let ctl: AbortController | null = null
  let running: Promise<void> | null = null

  async function resolveParty(p: PartyInput, idx: number, signal: AbortSignal): Promise<{ party: ResolvedParty; paced: boolean } | { error: string }> {
    const kind = classifyParty(p.name)
    const base: ResolvedParty = { ...p, idx, fold: foldOf(p.name), kind, tinSrc: '', conf: '', orgName: '' }
    const free = resolveFree(p, idx, { known: deps.known })
    if (free) return { party: free, paced: false }
    const r = await deps.lookup(p.name, signal)
    if ('error' in r) return { error: r.error }
    const m = r.match
    if (m.kind === 'found') return { party: { ...base, tin: m.tin, tinSrc: 'orginfo', conf: m.conf, orgName: m.orgName }, paced: !r.cached }
    return { party: { ...base, conf: m.kind === 'ambiguous' ? 'ambiguous' : 'none' }, paced: !r.cached }
  }

  async function run(scope: PartiesJobState['scope'], c: AbortController): Promise<void> {
    let inRow = 0
    try {
      const all = await deps.list(scope)
      const todo = all.filter((x) => deps.due(x.caseNumber))
      st.total = todo.length
      if (!todo.length) {
        st.note = scope === 'downloaded' ? 'Yuklangan qarorlarning hammasi allaqachon koʻrib chiqilgan' : 'Hamma qarorlar allaqachon koʻrib chiqilgan'
        return
      }
      for (const ref of todo) {
        if (c.signal.aborted) break
        const d = await deps.detail(ref, c.signal)
        if (c.signal.aborted) break
        if (d.kind === 'error') {
          st.failed++
          st.done++
          deps.save(ref, [], 'error', d.message)
          if (++inRow >= MAX_FAILS_IN_ROW) {
            st.phase = 'error'
            st.note = `Ketma-ket ${MAX_FAILS_IN_ROW} ta xato: ${d.message}. Sayt javob bermayapti: birozdan keyin qayta boshlang`
            return
          }
          await sleep(PARTY_CASE_GAP_MS, c.signal)
          continue
        }
        if (d.kind === 'absent') {
          inRow = 0
          st.absent++
          st.done++
          deps.save(ref, [], 'absent', 'sudda bu ish sahifasi yoʻq')
          await sleep(PARTY_CASE_GAP_MS, c.signal)
          continue
        }
        const parties: ResolvedParty[] = []
        let paced = false
        let failure = ''
        const counts = { n: 0, withTin: 0, unconfirmed: 0 }
        for (const [i, p] of d.parties.entries()) {
          if (c.signal.aborted) break
          const r = await resolveParty(p, i, c.signal)
          if ('error' in r) {
            failure = r.error
            break
          }
          if (r.paced) await sleep(PARTY_ORGINFO_GAP_MS, c.signal)
          paced = paced || r.paced
          parties.push(r.party)
          counts.n++
          if (r.party.tin) counts.withTin++
          else if (r.party.kind !== 'person' && (r.party.conf === 'ambiguous' || r.party.conf === 'none')) counts.unconfirmed++
        }
        if (c.signal.aborted) break
        if (failure) {
          // orginfo failed: the case is NOT marked done (it would never be looked at again); it is tried again later
          st.failed++
          st.done++
          deps.save(ref, [], 'error', `orginfo: ${failure}`)
          if (++inRow >= MAX_FAILS_IN_ROW) {
            st.phase = 'error'
            st.note = `Ketma-ket ${MAX_FAILS_IN_ROW} ta xato: orginfo: ${failure}. Birozdan keyin qayta boshlang`
            return
          }
          continue
        }
        inRow = 0
        deps.save(ref, parties, 'done', '')
        st.found++
        st.done++
        st.parties += counts.n
        st.withTin += counts.withTin
        st.unconfirmed += counts.unconfirmed
        if (!d.fromStore) await sleep(PARTY_CASE_GAP_MS, c.signal)
        void paced
      }
    } catch (e) {
      st.phase = 'error'
      st.note = e instanceof Error ? e.message : 'Tomonlarni aniqlab boʻlmadi'
    } finally {
      if (c.signal.aborted && st.phase === 'running') st.phase = 'stopped'
      else if (st.phase === 'running') st.phase = 'done'
      st.finishedAt = now()
      ctl = null
      running = null
    }
  }

  return {
    state: (): PartiesJobState => ({ ...st }),
    isRunning: (): boolean => st.phase === 'running',
    start(scope: PartiesJobState['scope']): { ok: true } | { ok: false; error: string } {
      if (st.phase === 'running') return { ok: false, error: 'Tomonlarni aniqlash allaqachon ketmoqda' }
      const c = new AbortController()
      ctl = c
      st = { ...IDLE_PARTIES_STATE, phase: 'running', scope, startedAt: now() }
      running = run(scope, c)
      return { ok: true }
    },
    /** pause: at once; what was done is in the database, so starting again goes on from the next case */
    stop: (): void => {
      if (st.phase === 'running') ctl?.abort()
    },
    clear: (): void => {
      if (st.phase !== 'running') st = { ...IDLE_PARTIES_STATE }
    },
    settled: (): Promise<void> => running ?? Promise.resolve(),
  }
}
