/**
 * PARTIES OF AN ORDER: who the plaintiff and the defendant of an order's case are, and which company (STIR) each one is.
 *
 * The flow (docs/orders.md › «Tomonlar»): order → its case number → the court's case page (names, as the court wrote them, usually Cyrillic; the page gives no STIR,
 * except rarely) → each name is looked up on orginfo.uz (script-insensitive: verified, a Cyrillic and a Latin spelling return the same list) → a result is ACCEPTED only
 * when its name is the court's name (`samePartyName`) and only one company matches; anything else is stored WITHOUT a STIR and marked, never guessed. A person (three
 * words, no legal form) has no STIR and is never sent to orginfo. All pure here; the fetching is `lib/public-orders/party-job`.
 */
import { distinctiveName, LEGAL_FORM, partyTokens, samePartyName } from './classify'
import { toOldLatin } from './uz-alphabet'
import { foldLookalikes, uzCyrToLat } from './translit'
import type { FullCaseData } from '@/lib/court-case-types'

export type PartyRoleKey = 'plaintiff' | 'defendant' | 'third'
/** `company`: has a legal form or quotes · `person`: a personal name · `other`: a state body, a bank, a branch (no legal form, but not a person) */
export type PartyKind = 'company' | 'person' | 'other'
/** how the STIR was got: the court's page, a scraped company of ours with the same name, orginfo; '' = none */
export type TinSource = 'case' | 'known' | 'orginfo' | ''
/**
 * `exact`: the same name · `partial`: the court's name is part of the registered one (or the reverse) · `brand`: only the brand word matched, and ONE working company has it (a court's «КАПИТАЛБАНК АТ БАНКИНИНГ СИРГАЛИ ФИЛИАЛИ»
 * is a branch of the bank: its parent's STIR, a weaker claim) · `liquidated`: the only registration with this name is a LIQUIDATED one (the STIR is
 * kept, but it is a weaker claim than an active company's) · `ambiguous`: several companies fit, none chosen · `none`: orginfo knows none · `given`/`known`: not looked up
 */
export type PartyConf = 'exact' | 'partial' | 'brand' | 'liquidated' | 'ambiguous' | 'none' | 'given' | 'known' | 'manual' | ''
/** the STIR is certain: the court gave it, it is one of our companies, the exact name is on orginfo, or the person confirmed it (`manual`) */
export const SURE_CONFS: readonly PartyConf[] = ['exact', 'given', 'known', 'manual']
export const SURE_SQL = SURE_CONFS.map((c) => `'${c}'`).join(', ')

/** a party as the Qarorlar list shows it */
export interface PartyView {
  role: PartyRoleKey
  name: string
  kind: PartyKind
  tin: string
  conf: PartyConf
}

export interface PartyInput {
  role: PartyRoleKey
  name: string
  /** the STIR the court's page gave for this party, when it gave one for a single party */
  tin: string
}

export interface ResolvedParty extends PartyInput {
  idx: number
  fold: string
  kind: PartyKind
  tinSrc: TinSource
  conf: PartyConf
  /** the name orginfo registered it under (when looked up) */
  orgName: string
}

const TIN = /^\d{9}$/
export const isTin = (s: unknown): s is string => typeof s === 'string' && TIN.test(s)

/** a party field may list several parties: separated by «;» or a new line, or a comma that starts another name */
const PARTS = /[;\n]+|,(?=\s*["«“”A-ZА-ЯЎҚҒҲa-zа-яўқғҳ0-9])/

const FORM = /(^|[^a-z])(mchj|aj|ooo|oao|ao|xk|uk|fx|yatt|ok|chp|mas'?uliyati cheklangan|cheklangan javobgarlik|aksiyadorlik|aktsiyadorlik|jamiyat|kooperativ|korxona|qo'?shma|xususiy)([^a-z]|$)/
const ENTITY = /(inspeksiya|boshqarma|hokimlik|hokimiyat|vazirlik|qo'?mita|agentlik|markaz|bank|prokuratura|departament|bo'?lim|davlat|filial|muassasa|uyushma|assotsiatsiya|fond|kengash|xizmat|sud\b|idora)/

const lat = (s: string): string => uzCyrToLat(s || '').toLowerCase().replace(/[ʻʼ’‘`´]/g, "'")

export function classifyParty(name: string): PartyKind {
  const l = lat(name)
  if (/["«»“”„]/.test(name) || FORM.test(l)) return 'company'
  if (ENTITY.test(l)) return 'other'
  const words = l.split(/\s+/).filter((w) => w.replace(/[.']/g, '').length > 0)
  if (words.length >= 2 && words.length <= 4 && words.every((w) => /^[a-z'.\-]+$/.test(w))) return 'person'
  return 'other'
}

/** the parties of one field («Daʼvogar» text), cleaned: empty and «-» dropped, every name once */
export function splitParties(text: unknown): string[] {
  if (typeof text !== 'string') return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of text.split(PARTS)) {
    const p = raw.replace(/\s+/g, ' ').trim()
    if (!p || p === '-' || p === '—' || seen.has(p)) continue
    seen.add(p)
    out.push(p)
  }
  return out
}

/** the parties of a case's page: the first page that names them (general, then the instances) */
export function partiesOfDetail(data: FullCaseData | null): PartyInput[] {
  const g = data?.general
  if (!g) return []
  const out: PartyInput[] = []
  const add = (role: PartyRoleKey, text: unknown, tin: unknown) => {
    const names = splitParties(text)
    for (const name of names) out.push({ role, name, tin: names.length === 1 && isTin(tin) ? tin : '' })
  }
  add('plaintiff', g.plaintiff, g.plaintiffTin)
  add('defendant', g.defendant, g.defendantTin)
  add('third', g.thirdParty, '')
  return out
}

/**
 * Words that say what KIND of body a name is, not WHICH one: «xorijiy korxona» (foreign enterprise), «davlat muassasasi» / «DM» (state institution), «unitar», the Russian «учреждение».
 * They are in the court's text but orginfo's AND-search for the full name finds nothing with them (a search that keeps «XORIJIY KORXONA» or «DAVLAT MUASSASASI» answers «nothing found», the
 * same name without them answers with the company), and the register writes some of them elsewhere («Toshkent shahar DAVLAT soliq boshqarmasi» for the court's «… SOLIQ BOSHQARMASI» DAVLAT MUASSASASI).
 * So they are left out of the search and ignored when two names are compared (`coreName`); they never decide which company it is.
 */
const NOISE = new Set(['xorijiy', 'xorij', 'davlat', 'muassasasi', 'muassasa', 'dm', 'duk', 'unitar', 'uchrejdeniye', 'uchrejdenie', 'uchrezhdenie'])
const NOISE_PHRASES =
  /(?<![\p{L}\p{N}])(?:(?:xorijiy|xorij|хорижий|хориж)\s+(?:korxona\w*|корхона\w*)|(?:davlat|давлат)\s+(?:unitar\s+|унитар\s+)?(?:korxona\w*|muassasa\w*|корхона\w*|муассаса\w*)|(?:unitar|унитар)\s+(?:korxona\w*|корхона\w*)|dm|дм|duk|дук|учреждение)(?![\p{L}\p{N}])/giu

/**
 * The name's distinctive words without the kind-of-body words above, for comparing two names. A name that is nothing but such words, or is left with fewer than six letters, keeps its
 * plain distinctive form (so «DAVLAT BANK» never becomes «bank»).
 */
export function coreName(s: string): string {
  const d = distinctiveName(s)
  const core = d.split(' ').filter((w) => w && !NOISE.has(w)).join(' ')
  return core.replace(/\s/g, '').length >= 6 ? core : d
}

/** the name in Latin, lower case, without legal-form and kind-of-body words, APOSTROPHES KEPT («o'zbekiston respublikasi …»); a name left with under six letters keeps its plain words */
export function latinQuery(src: string): string {
  const words = uzCyrToLat(src)
    .toLowerCase()
    .replace(/[ʻʼ’‘`´]/g, "'")
    .replace(/["«»“”„]/g, ' ')
    .split(/[^a-z0-9']+/)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean)
  const bare = (w: string): string => w.replace(/'/g, '')
  const core = words.filter((w) => !LEGAL_FORM.test(bare(w)) && !NOISE.has(bare(w)))
  const kept = core.join(' ')
  return kept.replace(/[^a-z0-9]/g, '').length >= 6 ? kept : words.filter((w) => !LEGAL_FORM.test(bare(w))).join(' ')
}

/**
 * What to type into orginfo's search for a name, in order (the next is tried only when the one before found NOTHING at all):
 *  1. the name in the court's own spelling (a Cyrillic query works) without quotes, the legal-form words AND the kind-of-body words («XORIJIY KORXONA», «DAVLAT MUASSASASI», «DM»);
 *  2. the Latin skeleton (spelling differences between the courts and the register: «prokab» / «процаб»), the same words;
 *  3. the name WITH its main legal form («ASKLEPIY MAS`ULIYATI CHEKLANGAN JAMIYAT»: a name that is only a brand finds many companies, and the register lists the right one when the form is kept).
 * Short ones (under 3 letters) are not searched.
 */
export function searchTerms(name: string): string[] {
  // every apostrophe variant (ʻ ʼ ’ ‘ ` ´) is the plain «'»: orginfo reads «O'zbekiston» as the words «o» and «zbekiston», and the same name with the apostrophe REMOVED («ozbekiston») is another word that
  // lists other companies. The 2026 letters (Ö Ğ Ş Ç) are written back in the old alphabet the register uses.
  const src = toOldLatin(foldLookalikes(name)).replace(/[ʻʼ’‘`´]/g, "'")
  const plain = src.replace(/["«»“”„]/g, ' ').replace(NOISE_PHRASES, ' ')
  const noAbbr = plain.replace(/(?<![\p{L}\p{N}])(mchj|aj|ooo|oao|xk|uk|fx|yatt|мчж|аж|ооо|оао|хк|ук)(?![\p{L}\p{N}])/giu, ' ')
  const own = noAbbr
    .replace(/(mas'?uliyati cheklangan jamiyat\w*|aksiyadorlik jamiyat\w*|aktsiyadorlik jamiyat\w*|масъулияти чекланган жамият\w*|акциядорлик жамият\w*)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const fold = latinQuery(src)
  const withForm = noAbbr.replace(/\s+/g, ' ').trim() // only differs from `own` when the court wrote the long form out («… MAS`ULIYATI CHEKLANGAN JAMIYAT»)
  // the name UP TO its long legal form, the form kept, what the court adds after it left off («"IMPEX-INSURANCE" AKSIYADORLIK JAMIYATI SUG'URTA TASHKILOTI» is «"Impex-Insurance" aksiyadorlik jamiyati» in
  // the register); with the form kept the register lists very few companies, so this is asked FIRST when the name has one
  const formEnd = formEndOf(withForm)
  const head = formEnd > 0 ? withForm.slice(0, formEnd).trim() : ''
  const upToForm = head.replace(/[^\p{L}\p{N}]/gu, '').length >= 6 ? head : ''
  // the quoted part is the company's own name; a branch or a prefix («ЧЭКИ "INVEST FINANCE BANK" АТБ СЕРГЕЛИ ФИЛИАЛИ») hides it from the search, the quoted words alone find its head office
  const quoted = quotedOf(src)
  // a further search only when it says something new: for a Latin name the skeleton is the same words (case and punctuation only), and asking orginfo twice for the same thing is a wasted request
  const canon = (t: string): string => t.toLowerCase().replace(/'/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const out: string[] = []
  for (const t of [upToForm, own, fold, quoted, withForm]) if (t.replace(/[^\p{L}\p{N}]/gu, '').length >= 3 && !out.some((o) => canon(o) === canon(t))) out.push(t)
  return out
}


/** a long legal form as the court writes it (the abbreviations MChJ / AJ… are not here: the register spells the form out) */
const FORM_PHRASE = /(mas'?uliyati\s+cheklangan\s+jamiyat\w*|aksiyadorlik\s+jamiyat\w*|aktsiyadorlik\s+jamiyat\w*|aksiyadorlik\s+tijorat\s+bank\w*|масъулияти\s+чекланган\s+жамият\w*|акциядорлик\s+жамият\w*)/iu

/** where the long legal form ENDS in this text, 0 when there is none, or when nothing of the name comes before it («AKSIYADORLIK JAMIYATI «UZBEKNEFTEGAZ»»: the brand follows the form) */
function formEndOf(text: string): number {
  const m = FORM_PHRASE.exec(text)
  if (!m || text.slice(0, m.index).replace(/[^\p{L}\p{N}]/gu, '').length < 6) return 0
  return m.index + m[0].length
}

/** the first quoted part of a name (the company's own name), at least six letters, apostrophes plain; '' when there is none */
export function quotedOf(text: string): string {
  const m = /["«“„]([^"»”“]{3,80})["»”“]/.exec(text)
  const q = (m?.[1] ?? '').replace(/[ʻʼ’‘`´]/g, "'").replace(/\s+/g, ' ').trim()
  return q.replace(/[^\p{L}\p{N}]/gu, '').length >= 6 ? q : ''
}

/**
 * The name without the descriptor the court adds AFTER its legal form («… AKSIYADORLIK JAMIYATI SUG'URTA TASHKILOTI»: the register has only «… aksiyadorlik jamiyati»). A tail that names a branch
 * («… FILIALI») is kept: that is another body, decided on its own.
 */
export function dropDescriptor(name: string): string {
  const src = toOldLatin(foldLookalikes(name)).replace(/[ʻʼ’‘`´]/g, "'")
  const end = formEndOf(src)
  if (!end) return name
  const tail = src.slice(end).trim()
  return !tail || BRANCHY.test(lat(tail)) ? name : src.slice(0, end)
}

/** the kind of company the form says: «mchj» (limited liability), «aj» (joint-stock, a bank «ATB» too), «xk» (private), «qk» (joint venture), «uk» (unitary); '' when the name says none */
export function legalFormOf(s: string): string {
  const t = lat(toOldLatin(foldLookalikes(s || '')))
  if (/mas'?uliyati\s+cheklangan|(^|[^a-z])(mchj|ooo)([^a-z]|$)/.test(t)) return 'mchj'
  if (/aksiyadorlik|aktsiyadorlik|tijorat\s+bank|(^|[^a-z])(aj|oao|ao|atb)([^a-z]|$)/.test(t)) return 'aj'
  if (/qo'?shma\s+korxona|(^|[^a-z])qk([^a-z]|$)/.test(t)) return 'qk'
  if (/xususiy\s+korxona|(^|[^a-z])xk([^a-z]|$)/.test(t)) return 'xk'
  if (/unitar|(^|[^a-z])uk([^a-z]|$)/.test(t)) return 'uk'
  return ''
}

export type NameMatch =
  | { kind: 'found'; tin: string; conf: 'exact' | 'partial' | 'brand' | 'liquidated' | 'manual'; orgName: string }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'none' }

export interface OrgHit {
  name: string
  tin: string
  /** false = liquidated (orginfo's red «Tugatilgan» badge); absent = not known (taken as active) */
  active?: boolean
}

/**
 * Pick the company for a court's name out of orginfo's results, or say honestly that none or several fit. A name usually has SEVERAL registrations (a famous bank has a dozen: the old
 * liquidated ones, its branches, the Cyrillic and Latin spellings), so the ACTIVE ones are looked at first: when exactly one active company has the name, that is it. Only when no
 * active one has it, a single liquidated one is taken (`liquidated`: a case against a company that no longer exists is real). Two or more that cannot be told apart: `ambiguous`.
 */
export function matchOrginfo(name: string, hits: readonly OrgHit[]): NameMatch {
  const valid = hits.filter((h) => isTin(h.tin))
  const full = name
  name = dropDescriptor(name)
  const want = coreName(name)
  // the same distinctive name is the same company even when it is short (samePartyName refuses a one-syllable skeleton on purpose: «os» would match anything)
  const exact = want.length >= 3 ? valid.filter((h) => coreName(h.name) === want) : []
  // PARTIAL = the court's name is INSIDE the registered one (the register adds a legal form or a longer style: «Ipoteka bank» → «IPOTEKA-BANK aksiyadorlik tijorat ipoteka banki»). The REVERSE
  // (a registered name inside a longer court name) is NOT accepted: the court's extra words («… Toshkent viloyati hududiy boshqarmasi») name a MORE SPECIFIC body, and the registered
  // one would be its parent: another company's STIR taken as this one's.
  const courtTokens = partyTokens(coreName(name))
  const same = valid.filter((h) => samePartyName(coreName(name), coreName(h.name)) && (() => { const t = partyTokens(coreName(h.name)); return t.length >= courtTokens.length && courtTokens.every((w) => t.includes(w)) })())
  const label = (h: OrgHit) => `${h.tin} ${h.name}${h.active === false ? ' (tugatilgan)' : ''}`.slice(0, 90)
  // the tiers, best first: an ACTIVE company with exactly this name, an ACTIVE one that has the name inside its registered (longer) one, then the same two among the LIQUIDATED.
  // A working company is preferred even to a liquidated namesake with the court's exact words: the court's «Ипотека банк» is the working bank, registered as «IPOTEKA-BANK aksiyadorlik
  // tijorat ipoteka banki», and not one of its ten old «Ипотека банк» registrations.
  const tier = (list: OrgHit[], conf: 'exact' | 'partial' | 'liquidated'): NameMatch | null => {
    if (!list.length) return null
    const tins = [...new Set(list.map((h) => h.tin))]
    if (tins.length === 1) return { kind: 'found', tin: tins[0]!, conf, orgName: list[0]!.name }
    // several companies with the same words: the one with the court's LEGAL FORM is the company («"DAR LYUKS" MAS'ULIYATI CHEKLANGAN JAMIYAT» is the MChJ, not a «DAR LYUKS» private enterprise or joint-stock company)
    const form = legalFormOf(full)
    const sameForm = form ? list.filter((h) => legalFormOf(h.name) === form) : []
    const formTins = [...new Set(sameForm.map((h) => h.tin))]
    if (formTins.length === 1) return { kind: 'found', tin: formTins[0]!, conf, orgName: sameForm[0]!.name }
    return { kind: 'ambiguous', candidates: list.slice(0, 5).map(label) }
  }
  const alive = (list: OrgHit[]) => list.filter((h) => h.active !== false)
  const dead = (list: OrgHit[]) => list.filter((h) => h.active === false)
  return tier(alive(exact), 'exact') ?? tier(alive(same), 'partial') ?? tier(dead(exact), 'liquidated') ?? tier(dead(same), 'liquidated') ?? { kind: 'none' }
}

const BRANCHY = /(filial|bo'?lim|boshqarma|vakolatxona|otd|mintaqaviy|hududiy)/

/** words that are not a company's own name: a country, a place, a kind of body. Never a brand (the search would only list a thousand unrelated bodies). */
const GENERIC_BRAND = new Set(['ozbekiston', 'ozbekistan', 'respublikasi', 'respublika', 'davlat', 'davlati', 'toshkent', 'viloyati', 'viloyat', 'shahar', 'shahri', 'tuman', 'tumani', 'milliy', 'markaziy', 'hududiy', 'boshqarma', 'boshqarmasi', 'agentligi', 'agentlik', 'vazirligi', 'vazirlik', 'qomitasi', 'inspeksiyasi', 'inspeksiya', 'markazi', 'markaz', 'kompaniyasi', 'korxonasi', 'uyushmasi', 'birlashmasi', 'fondi', 'instituti', 'universiteti', 'maktabi', 'kasalxonasi', 'muassasasi', 'tashkiloti', 'hokimligi', 'hokimiyati', 'sudi', 'prokuraturasi', 'xalq', 'xususiy', 'qoshma'])
/** what may follow a brand word for the court's name to be «the brand's bank / branch»: legal forms and bank / branch words and nothing that names something else */
const BRAND_TAIL = new Set(['at', 'atb', 'aj', 'ajb', 'ak', 'mchj', 'ooo', 'oao', 'xk', 'uk', 'bank', 'banki', 'bankining', 'banking', 'filiali', 'filial', 'filialining', 'sirgali', 'siyrgali', 'tijorat', 'aksiyadorlik', 'aktsiyadorlik', 'jamiyati', 'jamiyat', 'kommersiya', 'masuliyati', 'cheklangan', 'ning'])
const wordsOf = (s: string): string[] => lat(s).replace(/["«»“”„'’‘`ʻʼ]/g, '').split(/[^a-z0-9]+/).filter(Boolean)
const tailOnly = (words: string[]): boolean => words.every((w) => BRAND_TAIL.has(w))

/**
 * When the full name found NOTHING on orginfo (extra words such as «АТ БАНКИНИНГ СИРГАЛИ ФИЛИАЛИ» make its AND-search empty), the BRAND word alone is searched. A name's brand is its
 * first distinctive word, six letters at least (so «TOSHKENT» is never one) and only when the name has more words after it.
 */
export function brandTerm(name: string): string | null {
  // the brand is the name's FIRST word (a bank's own name opens the court's text); everything after it may only be legal-form / bank / branch words: «КАПИТАЛБАНК АТ БАНКИНИНГ СИРГАЛИ ФИЛИАЛИ» yes,
  // «O‘ZBEKISTON RESPUBLIKASI DAVLAT AKTIVLARINI BOSHQARISH AGENTLIGI … HUDUDIY BOSHQARMASI» no (a state body: its first word is the country, and a search for it lists a thousand others)
  const ws = wordsOf(name)
  if (!ws.length || ws[0]!.length < 6 || GENERIC_BRAND.has(ws[0]!) || !tailOnly(ws.slice(1))) return null
  const first = name
    .replace(/["«»“”„]/g, ' ')
    .split(/\s+/)
    .find((w) => w.length > 0 && distinctiveName(w).length >= 6)
  // the name must have more than one WORD (a hyphenated «ASKA-TRUST» is one: its brand would be the whole name, the search already done)
  const spoken = name.replace(/["«»“”„]/g, ' ').split(/\s+/).filter((w) => w && distinctiveName(w))
  return first && spoken.length >= 2 ? first.replace(/[^\p{L}\p{N}-]/gu, '') : null
}

/**
 * The brand-word results: ONE working company, not a branch or a department, whose first distinctive word is the court name's: its STIR with `brand` (weaker than a name match).
 * A page full of hits (ten: cut off) is a common word, not a brand: never decided.
 */
export function matchBrand(name: string, hits: readonly OrgHit[]): NameMatch {
  if (hits.length >= 10) return { kind: 'none' }
  const first = partyTokens(name)[0]
  if (!first || distinctiveName(name).split(' ')[0]!.length < 6) return { kind: 'none' }
  // a candidate is the brand's own company only when nothing but legal / bank words follow the brand in ITS name too: «KAPITALBANK ATB» yes, «O‘ZBEKISTON POCHTASI» for the brand «O‘ZBEKISTON» no
  const alive = hits.filter((h) => { const ws = wordsOf(h.name); return isTin(h.tin) && h.active !== false && partyTokens(h.name)[0] === first && !BRANCHY.test(lat(h.name)) && !GENERIC_BRAND.has(ws[0] ?? '') && tailOnly(ws.slice(1)) })
  const tins = [...new Set(alive.map((h) => h.tin))]
  if (tins.length === 1) return { kind: 'found', tin: tins[0]!, conf: 'brand', orgName: alive[0]!.name }
  return tins.length ? { kind: 'ambiguous', candidates: alive.slice(0, 5).map((h) => `${h.tin} ${h.name}`.slice(0, 90)) } : { kind: 'none' }
}

/**
 * A BRANCH of a bank or company acts under its head office: for «ЧЭКИ "INVEST FINANCE BANK" АТБ СЕРГЕЛИ ФИЛИАЛИ» the register lists no such branch, but the search for the quoted name lists the
 * head «"Invest Finance Bank" aksiyadorlik jamiyati» (and its other branches, which are not it). ONE working company whose own name is exactly the quoted one, and that is not itself a branch,
 * is the answer, with `brand` (weak: the court named a branch, the STIR is its head office's).
 */
export function matchHead(name: string, hits: readonly OrgHit[]): NameMatch {
  const q = quotedOf(toOldLatin(foldLookalikes(name)))
  if (!q || !BRANCHY.test(lat(toOldLatin(foldLookalikes(name))))) return { kind: 'none' }
  const want = coreName(q)
  if (want.replace(/\s/g, '').length < 6) return { kind: 'none' }
  const heads = hits.filter((h) => isTin(h.tin) && h.active !== false && !BRANCHY.test(lat(h.name)) && coreName(h.name) === want)
  const tins = [...new Set(heads.map((h) => h.tin))]
  if (tins.length === 1) return { kind: 'found', tin: tins[0]!, conf: 'brand', orgName: heads[0]!.name }
  return tins.length ? { kind: 'ambiguous', candidates: heads.slice(0, 5).map((h) => `${h.tin} ${h.name}`.slice(0, 90)) } : { kind: 'none' }
}

/** how many seconds between two case pages, and between two orginfo searches (the sites are not asked in bursts) */
/** the court's case API at ONE request in flight and this gap was measured safe (80 sequential `findByNumber` calls at 1 a second: no 429/403/5xx; docs/design-notes › «bill-cases»): the same pace as the by-number fill job */
export const PARTY_CASE_GAP_MS = 1_200
export const PARTY_ORGINFO_GAP_MS = 4_000
/**
 * The conveyor: ONE lane reads court pages (one shared 1.2 s pace: a second lane would only share it) while N lanes search orginfo names, each resting 4 s after its own search.
 * The pool sends every orginfo request through the NEXT worker (round robin), so with ten workers three lanes still ask each worker about once in 13 s. The person sets N.
 * A lane that fails drops out (the job never asks a failing site harder); after `PARTY_MAX_AHEAD` fetched pages are waiting for their names the court lane waits.
 */
export const PARTY_LANES = { min: 1, max: 6, default: 3 } as const
export const PARTY_MAX_AHEAD = 300
export const clampLanes = (n: unknown): number => {
  const v = Math.round(Number(n))
  return Number.isFinite(v) ? Math.min(PARTY_LANES.max, Math.max(PARTY_LANES.min, v)) : PARTY_LANES.default
}
/** a case the court has no page for is asked again after this long; one that failed (a site error) after this */
export const PARTY_ABSENT_RETRY_MS = 7 * 86_400_000
export const PARTY_ERROR_RETRY_MS = 12 * 3_600_000
/** a name orginfo did not know (or could not choose) is asked again after this long */
export const PARTY_NAME_RETRY_MS = 14 * 86_400_000

export interface PartiesJobState {
  phase: 'idle' | 'running' | 'stopped' | 'done' | 'error'
  /** `recheck`: only the cases marked by «Aniqlanmaganlarni qayta tekshirish» */
  scope: 'downloaded' | 'all' | 'recheck'
  /** cases to do when the run started, and how far it is */
  total: number
  done: number
  /** of the done cases: the court had a page / had none / the call failed */
  found: number
  absent: number
  failed: number
  /** parties written, and how their STIR came out */
  parties: number
  withTin: number
  unconfirmed: number
  note: string
  /** the orginfo lanes that are still working (a lane that failed dropped out); 0 when nothing runs */
  lanes: number
  /** seconds left AT THE SPEED OF THE LAST TWO MINUTES (0 = not known yet: too few cases done); the speed changes with the work, so it is a guide, not a promise */
  etaSec: number
  startedAt: number
  finishedAt: number
}

/** what the database holds (the card under Qarorlar shows it) */
export interface PartiesStats {
  cases: number
  absent: number
  /** cases whose look failed (a site error): asked again later by themselves */
  failed: number
  /** cases marked by «Aniqlanmaganlarni qayta tekshirish» and not yet looked at again */
  marked: number
  parties: number
  withTin: number
  unconfirmed: number
  names: number
}

export interface PartiesView {
  state: PartiesJobState
  stats: PartiesStats
  /** the person's switch: settle parties after each download, and go on with the sites when a run ends */
  settings: { afterDownload: boolean; lanes: number }
  /** only in the answer to «recheck»: how many cases were marked to be looked at again and how many remembered names were forgotten */
  recheck?: { cases: number; names: number; started: boolean }
}

export const IDLE_PARTIES_STATE: PartiesJobState = { phase: 'idle', scope: 'downloaded', total: 0, done: 0, found: 0, absent: 0, failed: 0, parties: 0, withTin: 0, unconfirmed: 0, note: '', lanes: 0, etaSec: 0, startedAt: 0, finishedAt: 0 }

/** the court type a stored order's case is asked in (`PublicCourtType` → the case services' own) */
export const courtOfOrder = (t: string): 'economic' | 'civil' | 'administrative' | 'criminal' | null =>
  t === 'ECONOMIC' ? 'economic' : t === 'CIVIL' ? 'civil' : t === 'ADMINISTRATIVE' ? 'administrative' : t === 'CRIMINAL' ? 'criminal' : null

export const PARTY_ROLE_LABEL: Record<PartyRoleKey, string> = { plaintiff: 'Daʼvogar', defendant: 'Javobgar', third: 'Uchinchi shaxs' }

/** the one line a list row shows: «Daʼvogar: X (STIR 207275139) · Javobgar: Y». A name whose STIR could not be chosen carries «?» (never a guessed STIR). */
/** a STIR that rests on a weaker claim than the exact name: part of the name, the brand word, a liquidated registration (shown with «≈», never as certain) */
export const isWeakConf = (c: string | undefined): boolean => c === 'partial' || c === 'brand' || c === 'liquidated'

export function partyLine(parties: readonly PartyView[], max = 3): string {
  const short = (s: string): string => (s.length > 56 ? `${s.slice(0, 55)}…` : s)
  const bits = parties.slice(0, max).map((p) => `${PARTY_ROLE_LABEL[p.role]}: ${short(p.name)}${p.tin ? ` (STIR ${p.tin}${isWeakConf(p.conf) ? ' ≈' : ''})` : p.kind !== 'person' && (p.conf === 'ambiguous' || p.conf === 'none') ? ' ?' : ''}`)
  return parties.length > max ? `${bits.join(' · ')} · +${parties.length - max}` : bits.join(' · ')
}

/** one scraped company and how many cases the ORDERS show for it that its own lists, found cases and bills do not (a count only: nothing is added) */
export interface PartiesGapRow {
  tin: string
  name: string
  /** distinct cases where this company is a party, its STIR confirmed (the court gave it, one of our companies, or the exact name on orginfo) */
  inOrders: number
  /** of those: already among the company's cases */
  known: number
  /** of those: NOT among its cases: what the orders would add */
  missing: number
  /** the missing ones by court type */
  missingByCourt: Record<string, number>
  /** cases where the STIR rests on a PARTIAL name match, not counted above (they would need a look first) */
  partialMissing: number
  /** the app holds NOTHING for this company yet (no list, found case or bill with a case): «yangi» is then every case the orders show */
  unread: boolean
}

export interface PartiesGap {
  /** how many cases the parties job has looked at (what the count rests on) */
  looked: number
  companies: PartiesGapRow[]
}

// ---- the person as judge: companies the matching could not settle ------------------------------------------------------------------------------------------

/** one company name the automatic matching could not settle, with how many parties and cases wait on it */
export interface Unresolved {
  /** the key of the name (`order_parties.fold`) */
  fold: string
  /** the court's spelling */
  name: string
  kind: PartyKind
  conf: PartyConf
  parties: number
  cases: number
  /** what orginfo returned for the name when it found several: «STIR name» */
  candidates: string[]
  /** what the app types into orginfo for this name */
  queries: string[]
  /** several companies have exactly this name: only the order's text tells them apart (`sameNameGroup`) */
  sameName: boolean
}

/** the company orginfo returns for a STIR the person typed (what they are asked to confirm) */
export interface JudgeCompany {
  tin: string
  name: string
  status: string
  address: string
  registered: string
  director: string
  url: string
}

// ---- why a party has no confirmed STIR (a local read: counts only) -----------------------------------------------------------------------------------------

/**
 * The reasons a COMPANY party has no confirmed STIR, the first that fits (a pure rule over what the database already holds, no site is asked):
 * `elsewhere` the very same name has ONE confirmed STIR in another case (the court gave it, one of our companies, or the exact name on orginfo): the easiest to settle ·
 * `ambiguous2` / `ambiguousMany` orginfo found two / several companies that fit and none was chosen · `noMatch` a name with a legal form that orginfo does not know (renamed,
 * liquidated long ago, spelled differently) · `short` a name too short or generic for a search to be trusted · `other` a state body, a branch or the like, which the register
 * may not list under that name · `unknown` none of these.
 */
export type WhyKey = 'elsewhere' | 'sameName' | 'ambiguous2' | 'ambiguousMany' | 'noMatch' | 'short' | 'other' | 'unknown'
export const WHY_KEYS: readonly WhyKey[] = ['elsewhere', 'sameName', 'ambiguous2', 'ambiguousMany', 'noMatch', 'short', 'other', 'unknown']

/** one distinct name among the unconfirmed parties, with how often it occurs and what the cache holds for it */
export interface PartyGroup {
  fold: string
  name: string
  kind: PartyKind
  conf: PartyConf
  parties: number
  cases: number
  /** the candidates orginfo returned (one per line: «STIR name»), '' when none */
  candidates: string
  /** when the name was asked on orginfo (epoch ms), 0 = never */
  askedAt: number
  /** how many DIFFERENT confirmed STIRs the same name has in other rows */
  elsewhere: number
}

/**
 * SEVERAL companies registered under EXACTLY the court's name (a foreign company's thirteen regional «… DOIMIY MUASSASASI» permanent establishments; four «ROZIYA» MChJ in four districts): nothing
 * about the NAME tells them apart, only the text of the order does. Such a name is left as it is and grouped: it is not re-asked on every run («Aniqlanmaganlarni qayta tekshirish» skips it) and
 * it is not counted among the names a better search could still settle. `candidates` are the lines orginfo's answer was stored as («STIR name», «(tugatilgan)» for a liquidated one).
 */
export function sameNameGroup(name: string, candidates: readonly string[]): boolean {
  const want = coreName(dropDescriptor(name))
  if (want.replace(/\s/g, '').length < 3) return false
  let n = 0
  for (const line of candidates) {
    const t = line.trim()
    if (!t) continue
    const alive = !/\(tugatilgan\)$/.test(t)
    const nm = t.replace(/^\d{9}\s+/, '').replace(/\s*\(tugatilgan\)$/, '')
    const core = coreName(dropDescriptor(nm))
    // a label is cut at 90 characters: a cut name is compared by its beginning
    if (alive && (core === want || (t.length >= 88 && want.startsWith(core) && core.length > 12))) n++
  }
  return n >= 2
}

export function whyUnconfirmed(g: PartyGroup): WhyKey {
  if (g.elsewhere === 1) return 'elsewhere'
  if (g.conf === 'ambiguous' && sameNameGroup(g.name, g.candidates.split('\n'))) return 'sameName'
  if (g.conf === 'ambiguous') return g.candidates.split('\n').filter((l) => l.trim()).length <= 2 ? 'ambiguous2' : 'ambiguousMany'
  if (g.conf === 'none') {
    if (g.kind === 'other') return 'other'
    if (distinctiveName(g.name).replace(/\s/g, '').length < 6) return 'short'
    return 'noMatch'
  }
  return 'unknown'
}

export interface PartiesWhyTop {
  name: string
  kind: PartyKind
  conf: PartyConf
  why: WhyKey
  parties: number
  cases: number
  candidates: string[]
  /** what the app types into orginfo for this name, in order (so the person can try the same by hand) */
  queries: string[]
}

export interface PartiesWhy {
  /** every party in the database, and how they divide */
  parties: number
  /** a STIR the court gave, one of our companies, or the exact name on orginfo */
  strong: number
  /** a STIR that rests on a weak claim (shown with ≈): part of the name, the brand word, a liquidated registration */
  weak: { partial: number; brand: number; liquidated: number }
  /** a person (no STIR exists to look for) or a party that was never sent to orginfo */
  notLooked: { person: number; other: number }
  /** companies with no confirmed STIR (the figure the card calls «tasdiqlanmagan») and how many DISTINCT names they are */
  unconfirmed: { parties: number; names: number }
  reasons: Array<{ key: WhyKey; parties: number; names: number }>
  /** names that the next run asks again (their last answer is older than the retry time) */
  reask: { parties: number; names: number }
  /** the most frequent unconfirmed names: settling one of them settles many parties */
  top: PartiesWhyTop[]
}

/** group → reasons, the names the next run asks again, and the most frequent ones (pure; the SQL that builds the groups is `lib/public-orders/party-why`) */
export function summarizeWhy(groups: readonly PartyGroup[], now: number, topN = 15): Pick<PartiesWhy, 'unconfirmed' | 'reasons' | 'reask' | 'top'> {
  const by = new Map<WhyKey, { parties: number; names: number }>(WHY_KEYS.map((k) => [k, { parties: 0, names: 0 }]))
  const reask = { parties: 0, names: 0 }
  const unconfirmed = { parties: 0, names: 0 }
  const tagged = groups.map((g) => ({ g, why: whyUnconfirmed(g) }))
  for (const { g, why } of tagged) {
    const r = by.get(why)!
    r.parties += g.parties
    r.names++
    unconfirmed.parties += g.parties
    unconfirmed.names++
    if (g.askedAt > 0 && now - g.askedAt >= PARTY_NAME_RETRY_MS) {
      reask.parties += g.parties
      reask.names++
    }
  }
  const top = tagged
    .slice()
    .sort((a, b) => b.g.parties - a.g.parties || b.g.cases - a.g.cases || a.g.name.localeCompare(b.g.name))
    .slice(0, topN)
    .map(({ g, why }) => ({ name: g.name, kind: g.kind, conf: g.conf, why, parties: g.parties, cases: g.cases, candidates: g.candidates.split('\n').filter((l) => l.trim()).slice(0, 3), queries: searchTerms(g.name) }))
  return { unconfirmed, reasons: WHY_KEYS.map((key) => ({ key, ...by.get(key)! })).filter((r) => r.parties > 0), reask, top }
}

// ---- the plan: what a run would cost, and which cases go first ----------------------------------------------------------------------------------------------

/** a case the job has still to do: its parties when the app already holds the court's page (free), else null (the page must be fetched first) */
export interface PlanCase {
  caseNumber: string
  parties: PartyInput[] | null
}

/**
 * What a run over the cases that are still to do would cost, counted before it starts (a local read: no site is asked).
 *  free    : the court's page is in the database and every party is settled without a request (the court gave its STIR, a person, a company of ours, a name asked before)
 *  stored  : the page is in the database but some company name has still to be searched on orginfo
 *  fetch   : the page is not in the database: one request to the court first (and then its names, which are not known yet)
 *  names   : the DISTINCT company names of `stored` cases that orginfo has to be asked (the same name is asked once)
 *  fetchNames : a guess for the names the `fetch` cases will bring, from how many the `stored` ones bring
 *  seconds : the time all of it takes at the job's pace
 */
export interface PartiesPlan {
  cases: number
  free: number
  stored: number
  fetch: number
  names: number
  fetchNames: number
  /** the time at the job's pace: with the names the fetched cases are GUESSED to bring (an upper bound: names repeat, and a repeated name is searched once) */
  seconds: number
  /** the time counting only the pages to fetch and the names already known: the lower bound */
  secondsMin: number
  /** the names first: after searching the K commonest names, how many of the `stored` cases are finished, and how long those K searches take */
  coverage: Array<{ names: number; cases: number; seconds: number }>
}

/** about this many seconds for one orginfo name: the gap, the answer's time, and now and then a second spelling or the brand word */
export const SECONDS_PER_ORGINFO_NAME = Math.round(((PARTY_ORGINFO_GAP_MS + 1_000) * 1.2) / 100) / 10
/** and for one court page (the gap and the answer's time) */
export const SECONDS_PER_CASE_PAGE = (PARTY_CASE_GAP_MS + 1_000) / 1000

/** the court lane and the orginfo lanes work at the same time: the run takes as long as the slower of the two */
export function estimateSeconds(p: Pick<PartiesPlan, 'fetch' | 'names' | 'fetchNames'>, lanes = 1): number {
  return Math.round(Math.max(p.fetch * SECONDS_PER_CASE_PAGE, ((p.names + p.fetchNames) * SECONDS_PER_ORGINFO_NAME) / clampLanes(lanes)))
}

/**
 * Sorts the cases by what they cost (free first, then those that only need orginfo, then those whose page has to be fetched; the order given is kept inside a group)
 * and counts. `free(party)` says whether a party is settled without a request.
 */
export function planOf(cases: readonly PlanCase[], free: (p: PartyInput) => boolean, lanes = 1): { order: number[]; plan: PartiesPlan } {
  const tier: number[] = []
  /** distinct company names still to search → in how many stored cases they are open; and each stored case's own open names */
  const freq = new Map<string, number>()
  const openOf = new Map<number, string[]>()
  let nStored = 0
  cases.forEach((c, i) => {
    if (!c.parties) {
      tier.push(2)
      return
    }
    nStored++
    const open = [...new Set(c.parties.filter((p) => !free(p)).map((p) => distinctiveName(p.name) || p.name.toLowerCase().slice(0, 100)))]
    for (const f of open) freq.set(f, (freq.get(f) ?? 0) + 1)
    tier.push(open.length ? 1 : 0)
    if (open.length) openOf.set(i, open)
  })
  const count = (t: number) => tier.filter((x) => x === t).length
  const fetch = count(2)
  // the names a fetched case will bring: as many per case as the stored ones bring (0.6 when none is stored to learn from)
  const ratio = nStored ? freq.size / nStored : 0.6
  const plan: PartiesPlan = { cases: cases.length, free: count(0), stored: count(1), fetch, names: freq.size, fetchNames: Math.round(fetch * ratio), seconds: 0, secondsMin: 0, coverage: [] }
  plan.seconds = estimateSeconds(plan, lanes)
  plan.secondsMin = estimateSeconds({ fetch, names: freq.size, fetchNames: 0 }, lanes)
  // THE NAMES FIRST: among the cases that only need orginfo, those that need ONE name go first and, among them, the commonest name first: one search then settles all its cases at once
  // (the next ones find the answer remembered), so the first minutes finish the most cases and an interrupted run has done the most it could
  const maxFreq = (i: number): number => Math.max(...(openOf.get(i) ?? [0]).map((f) => freq.get(f) ?? 0))
  const order = cases.map((_, i) => i).sort((a, b) => {
    if (tier[a] !== tier[b]) return tier[a]! - tier[b]!
    if (tier[a] === 1) return openOf.get(a)!.length - openOf.get(b)!.length || maxFreq(b) - maxFreq(a) || a - b
    return a - b
  })
  // the coverage curve: after searching the K commonest names, how many cases are finished (every name they need is among them)
  const ranked = [...freq.entries()].sort((x, y) => y[1] - x[1]).map(([f]) => f)
  for (const k of [...new Set([10, 100, 1000, ranked.length].map((x) => Math.min(x, ranked.length)).filter((x) => x > 0))].sort((x, y) => x - y)) {
    const top = new Set(ranked.slice(0, k))
    let done = 0
    for (const open of openOf.values()) if (open.every((f) => top.has(f))) done++
    plan.coverage.push({ names: k, cases: done, seconds: Math.round((k * SECONDS_PER_ORGINFO_NAME) / clampLanes(lanes)) })
  }
  return { order, plan }
}
