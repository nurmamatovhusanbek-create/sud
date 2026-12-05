/**
 * PURE logic for the public court-order library (public.sud.uz) — no I/O.
 *
 * The library's API (see docs/public-sud-api.md) lists «publications»: one row per published
 * order, with the case number, instance, a fixed `result` enum, court, judge, categories and a
 * `pdf` file id. It has NO parties and NO STIR, and the PDFs are anonymised by the court.
 * We keep a small local index of these rows (built by a date-window crawl) so a case's orders
 * can be looked up instantly instead of asking the slow search endpoint.
 */

import type { PartyView } from './order-parties'
import { caseStatusInfo } from './case-status'
import { classifyOutcome, type Classification, type PartyRole } from './classify'
import { uzCyrToLat } from './translit'

/** one request to the orders API every this many seconds (lib/public-orders/pace; PUBLIC_ORDERS_MIN_GAP_MS overrides) */
export const ORDERS_GAP_SECONDS_DEFAULT = 10
/** the rest between two PDF DOWNLOADS, counted from the end of the previous one (searches keep the start-to-start gap above) */
export const ORDERS_FILE_GAP_SECONDS_DEFAULT = 4
/** the site's DICTIONARIES (courts, categories, document types, judges) are small anonymous lists the site's own page asks for together: one starts every second, apart from the 10 s pace of searches */
export const ORDERS_DICT_GAP_SECONDS_DEFAULT = 1

export type PublicCourtType = 'ECONOMIC' | 'CIVIL' | 'ADMINISTRATIVE' | 'CRIMINAL'
export const PUBLIC_COURT_TYPES: PublicCourtType[] = ['ECONOMIC', 'CIVIL', 'ADMINISTRATIVE', 'CRIMINAL']

/** App court type → the library's `court_type`. */
export const PUBLIC_COURT_OF: Record<'economic' | 'civil' | 'administrative' | 'criminal', PublicCourtType> = {
  economic: 'ECONOMIC',
  civil: 'CIVIL',
  administrative: 'ADMINISTRATIVE',
  criminal: 'CRIMINAL',
}

/** The row as the API returns it (only what we read; everything is optional on purpose). */
export interface RawPublication {
  id?: string
  case_number?: string | null
  instance?: string | null
  result?: string | null
  court_names?: Record<string, string> | null
  responsible_judge_name?: string | null
  speaker_judge_name?: string | null
  categories?: Record<string, string>[] | null
  pdf?: { id?: string; name?: string; size?: number; mime_type?: string } | null
}

/** What we store: small on purpose (~200 bytes a row, ~680k rows for the whole library). */
export interface StoredOrder {
  id: string
  caseNumber: string
  instance: string
  result: string
  court: string
  judge: string
  category: string
  pdfId: string
  pdfName: string
  pdfSize: number
  courtType: PublicCourtType
}

const clean = (s: unknown): string => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '')
const pick = (m: Record<string, string> | null | undefined, order: string[]): string => {
  for (const k of order) if (m && clean(m[k])) return clean(m[k])
  return ''
}

/** Case numbers compare case- and space-insensitively («4-1001-2619/21743»). */
export const normalizeCaseNumber = (s: string): string => clean(s).replace(/\s+/g, '').toUpperCase()

/** Compact one API row. Rows with no id or no case number are unusable for a case lookup → null. */
export function compactPublication(raw: RawPublication, courtType: PublicCourtType): StoredOrder | null {
  const id = clean(raw.id)
  const caseNumber = normalizeCaseNumber(raw.case_number ?? '')
  if (!id || !caseNumber) return null
  return {
    id,
    caseNumber,
    instance: clean(raw.instance),
    result: clean(raw.result),
    court: pick(raw.court_names, ['uz_cyr', 'uz', 'ru', 'qq']),
    judge: clean(raw.responsible_judge_name) || clean(raw.speaker_judge_name),
    category: pick(raw.categories?.[0], ['uz', 'uz_cyr', 'ru', 'qq']),
    pdfId: clean(raw.pdf?.id),
    pdfName: clean(raw.pdf?.name),
    pdfSize: typeof raw.pdf?.size === 'number' ? raw.pdf.size : 0,
    courtType,
  }
}

// ---- result / instance ------------------------------------------------------------

export const PUBLIC_RESULT_LABEL: Record<string, string> = {
  FULFILLED: 'Daʼvo toʻliq qanoatlantirilgan',
  PARTIALLY_FULFILLED: 'Daʼvo qisman qanoatlantirilgan',
  REFUSED: 'Daʼvo rad etilgan',
  RETURNED: 'Daʼvo qaytarilgan',
  UNCONSIDERED: 'Koʻrmasdan qoldirilgan',
  CASE_ENDED: 'Ish yuritish tugatilgan',
}

export const PUBLIC_INSTANCE_LABEL: Record<string, string> = {
  FIRST: 'Birinchi instansiya',
  APPEAL: 'Apellyatsiya',
  CASSATION: 'Kassatsiya',
  CASSATION_REPEATED: 'Takroriy kassatsiya',
  INSPECTION: 'Taftish',
}

/** Oldest instance first, the way a case proceeds. */
export const PUBLIC_INSTANCE_ORDER = ['FIRST', 'APPEAL', 'CASSATION', 'CASSATION_REPEATED', 'INSPECTION']

export const sortOrders = (list: StoredOrder[]): StoredOrder[] =>
  [...list].sort((a, b) => {
    const ia = PUBLIC_INSTANCE_ORDER.indexOf(a.instance)
    const ib = PUBLIC_INSTANCE_ORDER.indexOf(b.instance)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.id.localeCompare(b.id)
  })

/**
 * The library's fixed `result` enum, judged from the company's side — through the SAME
 * rules as the free-text outcomes (core/classify.ts), never a second copy of them.
 */
const RESULT_PHRASE: Record<string, string> = {
  FULFILLED: "to'liq qanoatlantirilgan",
  PARTIALLY_FULFILLED: 'qisman qanoatlantirilgan',
  REFUSED: 'rad etilgan',
  RETURNED: 'qaytarilgan',
  UNCONSIDERED: "ko'rmasdan qoldirilgan",
  CASE_ENDED: 'tugatilgan',
}

export function classifyPublicResult(role: PartyRole, result: string): Classification {
  const phrase = RESULT_PHRASE[result]
  return phrase ? classifyOutcome(role, phrase) : 'pending'
}

// ---- dates (ISO yyyy-mm-dd, UTC arithmetic so DST can never skip or repeat a day) -----

export const isoDay = (d: Date): string => d.toISOString().slice(0, 10)

export function addDays(iso: string, n: number): string {
  const t = Date.parse(iso + 'T00:00:00Z')
  return new Date(t + n * 86_400_000).toISOString().slice(0, 10)
}

/** Whole days from `a` to `b` (b later → positive). */
export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86_400_000)

// ---- the order file --------------------------------------------------------------------

/**
 * `/public/onStream/<pdf.id>` wraps the PDF in a multipart/form-data envelope:
 *   --<boundary>\r\nContent-Disposition: form-data; name="file"; filename="…"\r\n
 *   Content-Type: application/octet-stream\r\nContent-Length: N\r\n\r\n<N bytes>\r\n--<boundary>--
 * Cut the payload out by Content-Length (falling back to the closing boundary).
 */
export function parseMultipartFile(buf: Uint8Array): { filename: string; bytes: Uint8Array } | null {
  const env = inspectEnvelope(buf)
  if (!env) return null
  const b = Buffer.from(buf)
  const headText = b.toString('latin1', 0, env.start)
  let start = env.start
  // a stray blank line or an extra header line before the file: the PDF starts where its own marker is (close to the head, never further than a kilobyte)
  if (b.toString('latin1', start, start + 5) !== '%PDF-' && !/Content-Transfer-Encoding:\s*base64/i.test(headText)) {
    const at = b.indexOf('%PDF-', start)
    // only blank space between the head and the marker (anything else, such as the head of an INNER envelope, is not skipped: the caller unwraps it as its own layer)
    if (at >= 0 && at - start <= 1024 && /^[\r\n\t ]*$/.test(b.toString('latin1', start, at))) start = at
  }
  // where the file ends: the part's own Content-Length when it fits, else the closing boundary (with ANY line ending before it, or none: the site's envelopes were seen
  // with CRLF in the head and a bare LF, or nothing, before the closing line), else a PDF that ends with its own end marker
  let end = -1
  if (start === env.start && env.declared !== null && env.start + env.declared <= buf.length) end = env.start + env.declared
  if (end < 0) {
    const closing = b.indexOf(`--${env.boundary}`, start)
    if (closing >= 0) {
      end = closing
      if (end > start && b[end - 1] === 0x0a) end--
      if (end > start && b[end - 1] === 0x0d) end--
    }
  }
  const text = (): Buffer => b.subarray(start, end >= 0 ? end : b.length)
  // a part sent as base64 text (Content-Transfer-Encoding): decode it
  if (/Content-Transfer-Encoding:\s*base64/i.test(headText)) {
    const decoded = Buffer.from(text().toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64')
    return decoded.subarray(0, 5).toString('latin1') === '%PDF-' ? { filename: env.filename, bytes: new Uint8Array(decoded) } : null
  }
  if (end < 0) {
    // the closing boundary never came (a cut-off answer), but a COMPLETE PDF may still be in what did: take it only when it ends with its own end marker, close to the end
    const rest = b.subarray(start)
    if (rest.subarray(0, 5).toString('latin1') !== '%PDF-') return null
    const eof = rest.lastIndexOf('%%EOF')
    if (eof < 0 || rest.length - eof > Math.max(2048, Math.floor(rest.length * 0.1))) return null
    end = start + eof + 5
  }
  return { filename: env.filename, bytes: buf.subarray(start, end) }
}

export interface EnvelopeInfo {
  boundary: string
  filename: string
  /** where the payload starts */
  start: number
  /** the part's own Content-Length, when it says one */
  declared: number | null
  /** the line ending the envelope uses */
  eol: '\r\n' | '\n'
}

/** The head of a multipart envelope (the `--boundary` line and the part's headers); null when the bytes are not one. */
export function inspectEnvelope(buf: Uint8Array): EnvelopeInfo | null {
  if (buf.length < 8 || buf[0] !== 0x2d || buf[1] !== 0x2d) return null // not "--"
  const b = Buffer.from(buf)
  let eol: '\r\n' | '\n' = '\r\n'
  let headEnd = b.indexOf('\r\n\r\n')
  if (headEnd < 0) {
    headEnd = b.indexOf('\n\n')
    eol = '\n'
    if (headEnd < 0) return null
  }
  const head = b.toString('latin1', 0, headEnd)
  const boundary = head.slice(2, head.indexOf(eol)).trim()
  if (!boundary) return null
  const lenMatch = /Content-Length:\s*(\d+)/i.exec(head)
  const nameMatch = /filename="([^"]*)"/i.exec(b.toString('utf8', 0, headEnd))
  return { boundary, filename: nameMatch ? nameMatch[1] : 'order.pdf', start: headEnd + (eol === '\r\n' ? 4 : 2), declared: lenMatch ? Number(lenMatch[1]) : null, eol }
}

/** A safe download name: the court's filename, made a plain `.pdf`. */
export function pdfFileName(name: string, fallback: string): string {
  const base = (clean(name) || fallback).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 120)
  return /\.pdf$/i.test(base) ? base : base + '.pdf'
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LEGACY_ID_RE = /^old-(economic|civil|administrative|criminal)-(\d{1,12})(?:-(\d{1,4}))?$/

/** The order ids we accept from a client (a uuid, or `old-<type>-<numeric id>` of the pre-2024 system) — nothing else reaches an upstream URL or a file name. */
export const isOrderFileId = (s: string): boolean => UUID_RE.test(s) || LEGACY_ID_RE.test(s)

/** The file's path on adolatapi1.sud.uz for an accepted id (null for anything else). Pure: the id fully decides the path. */
export function orderFilePath(pdfId: string): string | null {
  if (UUID_RE.test(pdfId)) return `/public/onStream/${pdfId}`
  const m = LEGACY_ID_RE.exec(pdfId)
  if (!m) return null
  const [, kind, n, t] = m
  if (kind === 'economic') return `/publication-proxy/api/file/download/${n}/`
  if (kind === 'civil') return `/publication-proxy/api/file/civil/${n}/`
  if (kind === 'criminal') return `/publication-proxy/api/file/criminal/${n}/`
  return `/publication-proxy/api/file/administrative/${n}/${t ?? ADMIN_DOC_TYPE}`
}

// ---- published vs unpublished decisions of one case ---------------------------------------

/** A decision the court-case data (jadval) already gives us, per instance — with or without a published PDF. */
export interface KnownDecision {
  instance: 'FIRST' | 'APPEAL' | 'CASSATION' | 'INSPECTION'
  date: string
  text: string
  /** the court and judge OF THIS INSTANCE (from the case data), when known */
  court?: string
  judge?: string
}

export interface CaseOrdersView {
  /** every published order, oldest instance first, with the case-data decision of the same instance (if any) */
  published: { order: StoredOrder; decision: KnownDecision | null }[]
  /** decisions we know from the case data but the library has NO order for */
  unpublished: KnownDecision[]
}

/**
 * Line up what the case data says (decisions per instance) with what the library published.
 * A decision is «unpublished» when no published order exists for its instance. Note this is only meaningful
 * once the case was actually looked up — the caller decides whether to call it «unpublished» or «unchecked».
 */
export function splitDecisions(known: KnownDecision[], published: StoredOrder[]): CaseOrdersView {
  const byInstance = new Map(known.map((d) => [d.instance, d]))
  const have = new Set(published.map((o) => o.instance))
  return {
    published: sortOrders(published).map((order) => ({ order, decision: byInstance.get(order.instance as KnownDecision['instance']) ?? null })),
    unpublished: known.filter((d) => !have.has(d.instance)),
  }
}

// ---- when does a case need (re)checking? ------------------------------------------------------
//
// A published order never goes away, so a case's found orders are permanent: they are never asked for again.
// What CAN change is the case itself — an appeal or cassation adds a new instance, and a decision may be
// published days or weeks after it is made. So a case is re-checked only when (a) it was never checked,
// (b) its case data changed (its «signature»), or (c) nothing was found yet and a back-off has elapsed
// (the publication lag: 3 days, then 14, then 45; after that it waits for the case to change).

/** The instances a case can have orders in; searched separately because the filtered search is far faster. */
export const LOOKUP_INSTANCES = ['FIRST', 'APPEAL', 'CASSATION', 'INSPECTION'] as const

export const CHECK_BACKOFF_MS = [3, 14, 45].map((d) => d * 86_400_000)
export const RETRY_ERROR_AFTER_MS = 10 * 60_000

/** What we remember about one case's library lookups. */
export interface CaseCheck {
  caseNumber: string
  /** ISO time of the last attempt */
  at: string
  /** the case-data signature at that time */
  sig: string
  /** instances with a published order — permanent */
  seen: string[]
  /** consecutive full checks that found nothing new (drives the back-off) */
  misses: number
  /** set when the last attempt failed (network/timeout) */
  error?: string
}

// ---- which cases can have an order at all? ---------------------------------------------------

const EMPTY_RESULT = /^[\s\-–—.]*$/
const APPEAL_STATUS = /апелл|apell|кассац|kassats|назорат|nazorat|тафтиш|taftish/i
const ONGOING_STATUS = /юритув|yurituv|кўриб\s*чиқ|ko[ʻʼ'’`]?rib\s*chiq|қабул\s*қилинди|қабул\s*қилинган|qabul\s*qilindi|qabul\s*qilingan/i

/**
 * A case still being heard in the FIRST instance (no outcome yet, not in appeal/cassation/supervision) has no
 * decision, so nothing can be published: asking the library about it is a wasted, slow request. Once it is
 * decided, or moves to a higher court (whose first-instance order already exists), it is worth a look.
 * Conservative on purpose: only a recognised «ongoing» status (or none) with an EMPTY result counts as ongoing;
 * anything else (terminated, suspended, unknown wording) is still checked.
 */
export function isOngoingFirstInstance(c: { result?: string; caseStatus?: string }): boolean {
  if (!EMPTY_RESULT.test(c.result ?? '')) return false
  const status = clean(c.caseStatus ?? '')
  if (APPEAL_STATUS.test(status)) return false
  const info = caseStatusInfo(status)
  // the court's real statuses: being heard / scheduled / registered / a draft not sent to court have no order yet; finished, archived or
  // refused at the chancellery may (a finished case with no result text is exactly the one to look up), unknown stays «check»
  if (info) return info.stage === 'ongoing' || info.stage === 'draft' || info.stage === 'refused'
  return EMPTY_RESULT.test(status) || ONGOING_STATUS.test(status)
}

/** Changes whenever the case moves on (status, outcome, next hearing) — the trigger for a re-check. */
export function caseSignature(c: { caseStatus?: string; result?: string; hearingDate?: string }): string {
  const n = (v: string | undefined) => clean(v ?? '').toLowerCase()
  return [n(c.caseStatus), n(c.result), n(c.hearingDate)].join('|')
}

/**
 * What every caller (Kuzatuv, the Sud ishlari list) sends for a case. ONE shape on purpose: the signature is built
 * from the same two fields everywhere, so two screens never make each other's «changed» look like a change.
 */
export function orderJobCase(c: { caseNumber: string; courtType: string; result?: string; caseStatus?: string }) {
  const result = c.result ?? ''
  const caseStatus = c.caseStatus ?? ''
  return { caseNumber: c.caseNumber, courtType: c.courtType, sig: caseSignature({ caseStatus, result }), result, caseStatus }
}

export type CheckReason = 'new' | 'forced' | 'retry-error' | 'sig-changed' | 'backoff' | 'done' | 'waiting'

export interface CheckPlan {
  run: boolean
  /** the instances still worth asking about (published ones are never re-asked) */
  instances: string[]
  reason: CheckReason
}

export function planCheck(prev: CaseCheck | null, sig: string, now: number, force = false): CheckPlan {
  const seen = new Set(prev?.seen ?? [])
  const instances = LOOKUP_INSTANCES.filter((i) => !seen.has(i)) as string[]
  if (!prev) return { run: true, instances, reason: 'new' }
  if (!instances.length) return { run: false, instances, reason: 'done' } // every instance already published: permanent
  if (force) return { run: true, instances, reason: 'forced' }
  const age = now - Date.parse(prev.at)
  if (prev.error) return age >= RETRY_ERROR_AFTER_MS ? { run: true, instances, reason: 'retry-error' } : { run: false, instances, reason: 'waiting' }
  if (sig !== prev.sig) return { run: true, instances, reason: 'sig-changed' }
  const wait = CHECK_BACKOFF_MS[prev.misses]
  if (wait !== undefined && age >= wait) return { run: true, instances, reason: 'backoff' }
  return { run: false, instances, reason: 'waiting' }
}

// ---- searching the stored orders (the Qarorlar page) --------------------------------------------

/** `saved`: the PDF is on this computer · `gone`: it was saved once and the file is no longer there («Mavjud emas») · `never`: never downloaded. */
export type LibraryState = 'saved' | 'gone' | 'never'

export interface LibraryItem extends StoredOrder {
  state: LibraryState
  /** the PDF is on this computer now (opens at once, no captcha) — `state === 'saved'` */
  downloaded: boolean
  /** the file's size: now for `saved`, when it was last saved for `gone`, 0 for `never` */
  size: number
  /** when the PDF was (last) saved (ms), 0 for `never` */
  savedAt: number
  /** the person cleared it from the lists («Tozalash» / «Oʻchirish»): out of the lists and counts, but its record is kept and a search still finds it.
   *  A downloaded order can be cleared too: only its row goes; the PDF stays on disk and opens in one click from the «Tozalangan» view. */
  hidden: boolean
  /** the parties of the case (plaintiff, defendant, third), once the parties job has looked at it: only on the page's window, filled by the route */
  parties?: PartyView[]
}

export type LibraryStatus = 'all' | LibraryState | 'hidden'

export interface LibraryQuery {
  /** a case number or a part of it («2615»), or words from the court / judge / category (Latin or Cyrillic) */
  q: string
  status: LibraryStatus
  courtType?: PublicCourtType | ''
  instance?: string
  /** pdf ids (lower case) the person cleared */
  hidden?: ReadonlySet<string>
  /** the case numbers where a PARTY matches the query (a name or a STIR typed in the search box): they match like a case number does */
  partyCases?: ReadonlySet<string>
  offset: number
  limit: number
}

/** Cyrillic court names and Latin queries meet in one folded form: Latin, lower case, one kind of apostrophe. */
export const fold = (s: string): string => uzCyrToLat(s).toLowerCase().replace(/[ʻʼ’‘`´]/g, "'").replace(/\s+/g, ' ').trim()
const hayOf = new WeakMap<StoredOrder, string>()
const haystack = (o: StoredOrder): string => {
  let h = hayOf.get(o)
  if (h === undefined) hayOf.set(o, (h = fold([o.court, o.judge, o.category, o.pdfName].join(' '))))
  return h
}

/**
 * Orders matching the page's filters (`history` = what the download log remembers, for telling «gone» from «never»). A query that looks like a case number («4-1001-2615/40333», «2615», «40333», «4-1001»)
 * matches any case number containing it; words match the court, judge, category or file name. Downloaded orders come first,
 * newest first, then by case number. `total` counts the matches, `items` is the requested window, `counts` how the
 * matches split by download state (so the switch can show them) before the status filter is applied. Downloaded first (newest
 * first), then the ones whose file is gone, then the never-downloaded, by case number.
 */
export function searchLibrary(
  orders: StoredOrder[],
  saved: Map<string, { size: number; savedAt: number }>,
  history: Map<string, { size: number; savedAt: number }>,
  opts: LibraryQuery,
): { total: number; items: LibraryItem[]; counts: { all: number; saved: number; gone: number; never: number; hidden: number } } {
  const qn = normalizeCaseNumber(opts.q)
  const ql = fold(opts.q)
  const searching = !!opts.q.trim()
  // light records first (no copy of the order): only the page's window becomes `LibraryItem`s. With thousands of orders, a spread copy of every one on every page turn was the cost.
  interface Row { o: StoredOrder; state: LibraryState; size: number; savedAt: number; hidden: boolean }
  const matched: Row[] = []
  for (const o of orders) {
    if (opts.courtType && o.courtType !== opts.courtType) continue
    if (opts.instance && o.instance !== opts.instance) continue
    if (qn && !o.caseNumber.includes(qn) && !(ql && haystack(o).includes(ql)) && !opts.partyCases?.has(o.caseNumber)) continue
    const key = o.pdfId.toLowerCase()
    const f = o.pdfId ? saved.get(key) : undefined
    const h = o.pdfId && !f ? history.get(key) : undefined
    const state: LibraryState = f ? 'saved' : h ? 'gone' : 'never'
    matched.push({ o, state, size: (f ?? h)?.size ?? 0, savedAt: (f ?? h)?.savedAt ?? 0, hidden: !!o.pdfId && !!opts.hidden?.has(key) })
  }
  // cleared orders stay out of the lists and counts — except when the person SEARCHES (then every match shows, with its
  // download button) or opens the «Tozalangan» view itself
  const visible = searching ? matched : matched.filter((r) => !r.hidden)
  const counts = { all: visible.length, saved: 0, gone: 0, never: 0, hidden: 0 }
  for (const r of visible) counts[r.state]++
  for (const r of matched) if (r.hidden) counts.hidden++
  const out = opts.status === 'hidden' ? matched.filter((r) => r.hidden) : opts.status === 'all' ? visible : visible.filter((r) => r.state === opts.status)
  const rank: Record<LibraryState, number> = { saved: 0, gone: 1, never: 2 }
  out.sort((a, b) => rank[a.state] - rank[b.state] || b.savedAt - a.savedAt || a.o.caseNumber.localeCompare(b.o.caseNumber) || a.o.instance.localeCompare(b.o.instance))
  const start = Math.max(0, opts.offset)
  const items: LibraryItem[] = out.slice(start, start + Math.max(1, opts.limit)).map((r) => ({ ...r.o, state: r.state, downloaded: r.state === 'saved', size: r.size, savedAt: r.savedAt, hidden: r.hidden }))
  return { total: out.length, items, counts }
}

// ---- the pre-2024 system («2024 dan avval»): a different back end, numeric ids, plain PDFs ----------------

/** The administrative list is asked for this document type (the site's own filter); the file path repeats it. */
export const ADMIN_DOC_TYPE = 17

/** Pre-2024 lists, filtered by `caseNumber` (verified live: each returns only that case). Path + query, no host. */
export function legacySearchPath(courtType: PublicCourtType, caseNumber: string): string {
  const cn = `caseNumber=${encodeURIComponent(normalizeCaseNumber(caseNumber))}&size=30&page=0`
  switch (courtType) {
    case 'ECONOMIC':
      return `/publication-proxy/unauthorized/publications?${cn}&court_type=ECONOMIC`
    case 'CIVIL':
      return `/publication-proxy/api/civil/publication/page?${cn}&court_type=CIVIL`
    case 'ADMINISTRATIVE':
      return `/publication-proxy/unauthorized/administrative/conflict?type=${ADMIN_DOC_TYPE}&${cn}&court_type=ADMINISTRATIVE`
    case 'CRIMINAL':
      return `/publication-proxy/criminal/findAll?${cn}&court_type=CRIMINAL`
  }
}

/** Rows of a pre-2024 list answer: `{data: [...]}`, or `data` as a JSON string (criminal), or `{data: {content: [...]}}`. */
export function legacyRows(json: unknown): Record<string, unknown>[] {
  let d: unknown = (json as { data?: unknown } | null)?.data ?? json
  if (typeof d === 'string') {
    try {
      d = JSON.parse(d)
    } catch {
      return []
    }
  }
  const arr = Array.isArray(d) ? d : Array.isArray((d as { content?: unknown } | null)?.content) ? (d as { content: unknown[] }).content : []
  return arr.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
}

/** The pre-2024 system numbers instances 1..4 (first, appeal, cassation, taftish). Anything else stays blank. */
const LEGACY_INSTANCE: Record<number, string> = { 1: 'FIRST', 2: 'APPEAL', 3: 'CASSATION', 4: 'INSPECTION' }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : null)
const txt = (v: unknown): string => clean(v)

/**
 * Compact one pre-2024 row into the same shape as a new-system order. The PDF id is `old-<type>-<file key>`:
 * economic → the attachment's file id; civil / criminal → the claimId; administrative → claimId + document type.
 * A row with no case number or no way to a file is unusable → null.
 */
export function compactLegacy(raw: Record<string, unknown>, courtType: PublicCourtType): StoredOrder | null {
  const caseNumber = normalizeCaseNumber(txt(raw.caseNumber))
  const rowId = num(raw.id) ?? (txt(raw.id) || null)
  const claimId = num(raw.claimId)
  if (!caseNumber || rowId === null) return null
  const kind = courtType.toLowerCase()
  let fileKey: string | null = null
  let fileName = ''
  let fileSize = 0
  let category = txt(raw.category) || txt(raw.claimCategory)
  if (courtType === 'ECONOMIC') {
    const att = (Array.isArray(raw.attachmentsList) ? raw.attachmentsList : []) as { fileData?: { id?: unknown; name?: unknown; size?: unknown } }[]
    const f = att.map((a) => a?.fileData).find((d) => num(d?.id) !== null)
    if (f) {
      fileKey = String(num(f.id))
      fileName = txt(f.name)
      fileSize = num(f.size) ?? 0
    }
    category = txt((raw.publicationType as { name?: unknown } | null)?.name) || category
  } else if (claimId !== null) {
    fileKey = courtType === 'ADMINISTRATIVE' ? `${claimId}-${ADMIN_DOC_TYPE}` : String(claimId)
    const fd = raw.fileData as { name?: unknown; size?: unknown } | null | undefined
    fileName = txt(fd?.name)
    fileSize = num(fd?.size) ?? 0
    if (courtType === 'CRIMINAL') category = Array.isArray(raw.claimDocumentType) ? raw.claimDocumentType.map(txt).filter(Boolean).join(', ') : category
  }
  return {
    id: `old-${kind}-${rowId}`,
    caseNumber,
    instance: typeof raw.instance === 'number' ? (LEGACY_INSTANCE[raw.instance] ?? '') : '',
    result: txt(raw.result),
    court: txt(raw.dbName),
    judge: txt(raw.judge),
    category,
    pdfId: fileKey ? `old-${kind}-${fileKey}` : '',
    pdfName: fileName,
    pdfSize: fileSize,
    courtType,
  }
}

/**
 * Which court a case number belongs to, from its first digit (seen in the library: 1 criminal, 2 civil, 3 and 5
 * administrative, 4 economic). Only a default for the manual lookup box; the person can change it.
 */
export function courtTypeOfCase(caseNumber: string): PublicCourtType | null {
  const d = normalizeCaseNumber(caseNumber).charAt(0)
  return d === '1' ? 'CRIMINAL' : d === '2' ? 'CIVIL' : d === '3' || d === '5' ? 'ADMINISTRATIVE' : d === '4' ? 'ECONOMIC' : null
}

// ---- the «Barchasini yuklash» job (lib/public-orders/download-job) -------------------------------------------------
export type DownloadProblemKind = 'manual' | 'removed' | 'missing' | 'other'

export interface DownloadProblem {
  pdfId: string
  caseNumber: string
  instance: string
  kind: DownloadProblemKind
  /** what is wrong, in words for the person */
  message: string
}

/** a bunch of problems that are one problem: «the site has no file» for 41 orders is one line with 41 case numbers under it, not 41 lines */
export interface ProblemGroup {
  kind: DownloadProblemKind
  /** the wording for the group (the first problem's own text, or the shared one) */
  message: string
  items: DownloadProblem[]
}

/** Problems with the same cause, together (in the order they first appeared). The cause is the kind and the message with its numbers and quoted samples taken out («301 bayt» and the file's own path are not part of the cause). */
export function groupProblems(problems: readonly DownloadProblem[]): ProblemGroup[] {
  const groups = new Map<string, ProblemGroup>()
  for (const p of problems) {
    const key = p.kind === 'missing' ? 'missing' : `${p.kind}|${p.message.replace(/«[^»]*»/g, '«…»').replace(/\d+/g, '#')}`
    const g = groups.get(key)
    if (g) g.items.push(p)
    else groups.set(key, { kind: p.kind, message: p.message, items: [p] })
  }
  return [...groups.values()]
}

export type DownloadJobPhase = 'idle' | 'running' | 'done' | 'stopped'

export interface DownloadJobState {
  phase: DownloadJobPhase
  total: number
  /** orders handled so far (saved, skipped or failed) */
  done: number
  /** saved by this job (a file already on disk is not counted) */
  ok: number
  /** orders removed from the metadata (the file can never be downloaded) */
  removed: number
  /** not tried because the site refused automatic downloads: press again later */
  deferred: number
  problems: DownloadProblem[]
  /** the order being downloaded now */
  current: string
  /** a job-level reason it ended early (the disk refused the file), or why it is waiting */
  note: string
  /** the captcha readers' quota is used up and is back at this time (ms): the job is WAITING for it (a manual run) or stopped and says when to go on (a timed run); 0 = no */
  resumeAt: number
  startedAt: number
  finishedAt: number
  /** the last events of the run (the newest last, at most 60): why it waited, what failed, why it stopped: the page shows them after the fact */
  log: DownloadLogLine[]
  /** the last time the run did something (an order started, a wait ticked): a running job that has been silent for minutes is stuck */
  activeAt: number
}

export interface DownloadLogLine {
  at: number
  text: string
}


// ---- «Filtr boʻyicha olish»: the site's own filtered list, paged (lib/public-orders/filter-job) -------------------------

/** The filters of the site's form that the app can ask for (the NEW system, «2024 dan keyin»). Every field but the court type is optional. */
export interface FilterSearch {
  courtType: Exclude<PublicCourtType, 'CRIMINAL'>
  /** a court's uuid (`/publications/courts`), «Toshkent shahar iqtisodiy sudi» and so on */
  courtId?: string
  /** `YYYY-MM-DD` (the site's own meaning of the date is not verified: publication or decision date) */
  startDate?: string
  endDate?: string
  instance?: 'FIRST' | 'APPEAL' | 'CASSATION' | 'CASSATION_REPEATED' | 'INSPECTION'
  /** ids from the site's dictionaries (`/publications/categories`, `/document_types`, `/judges/<court>`): the site's own ids, so only their SHAPE is checked */
  categoryId?: string
  documentTypeId?: string
  judgeId?: string
  /** the site's «koʻchar mulk» switch; sent only when set */
  movable?: boolean
}

const DICT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export const FILTER_PAGE_SIZE = 100
/**
 * Waits before trying a page again when the SITE failed it (a restarting database answers «HTTP 500 terminating connection due to administrator command», a gateway times out):
 * four tries, each a longer rest, then the search stops with its place kept as before. Seconds.
 */
export const FILTER_RETRY_WAITS = [30, 60, 120, 240] as const
/** Did the site (or the road to it) fail for a moment, so that asking the same page again later is sensible? A refusal by the firewall is NOT (waiting does not lift it and each request lengthens the block). */
export function isTransientUpstream(message: string): boolean {
  if (/WAF|firewall|himoya tizimi/i.test(message)) return false
  return /HTTP 5\d\d|timeout|timed out|vaqt tugadi|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|terminated|network/i.test(message)
}
/** the most pages one search takes (100 rows each): a search is a narrow question, not a copy of the library (docs/public-sud-api.md › «Do not bulk-harvest») */
export const FILTER_MAX_PAGES = 60
/** with «Oxirigacha» (the person asked for the whole list in one go) the cap is this: still the same pace, one page per 10 s, the place saved after every page */
export const FILTER_HARD_MAX_PAGES = 1000
export const FILTER_INSTANCES = ['FIRST', 'APPEAL', 'CASSATION', 'CASSATION_REPEATED', 'INSPECTION'] as const
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** What a client sent, checked: only values the site's list accepts ever reach its URL. */
export function validateFilterSearch(input: unknown): { ok: true; value: FilterSearch } | { ok: false; error: string } {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const type = typeof b.courtType === 'string' ? b.courtType.toUpperCase() : ''
  if (type !== 'ECONOMIC' && type !== 'CIVIL' && type !== 'ADMINISTRATIVE') return { ok: false, error: 'Sud turi: iqtisodiy, fuqarolik yoki maʼmuriy' }
  const v: FilterSearch = { courtType: type }
  if (b.courtId !== undefined && b.courtId !== '') {
    if (typeof b.courtId !== 'string' || !UUID_RE.test(b.courtId.trim())) return { ok: false, error: 'Sud identifikatori notoʻgʻri (uuid boʻlishi kerak)' }
    v.courtId = b.courtId.trim().toLowerCase()
  }
  for (const k of ['startDate', 'endDate'] as const) {
    const x = b[k]
    if (x === undefined || x === '') continue
    if (typeof x !== 'string' || !ISO_DAY.test(x) || Number.isNaN(Date.parse(`${x}T00:00:00Z`))) return { ok: false, error: 'Sana YYYY-MM-DD shaklida boʻlishi kerak' }
    v[k] = x
  }
  if (v.startDate && v.endDate && v.startDate > v.endDate) return { ok: false, error: 'Boshlanish sanasi tugash sanasidan keyin' }
  if (b.instance !== undefined && b.instance !== '') {
    if (typeof b.instance !== 'string' || !(FILTER_INSTANCES as readonly string[]).includes(b.instance)) return { ok: false, error: 'Instansiya notoʻgʻri' }
    v.instance = b.instance as FilterSearch['instance']
  }
  for (const k of ['categoryId', 'documentTypeId', 'judgeId'] as const) {
    const x = b[k]
    if (x === undefined || x === '' || x === null) continue
    const id = typeof x === 'number' ? String(x) : x
    if (typeof id !== 'string' || !DICT_ID_RE.test(id.trim())) return { ok: false, error: 'Filtr identifikatori notoʻgʻri' }
    v[k] = id.trim()
  }
  if (b.movable === true) v.movable = true
  return { ok: true, value: v }
}

/** One page of the site's list for these filters (the order of the query is the site's own). */
export function filterListPath(f: FilterSearch, page: number, size: number = FILTER_PAGE_SIZE): string {
  const q = new URLSearchParams({ size: String(size), page: String(page), court_type: f.courtType })
  if (f.courtId) q.set('court_id', f.courtId)
  if (f.startDate) q.set('startDate', f.startDate)
  if (f.endDate) q.set('endDate', f.endDate)
  if (f.instance) q.set('instance', f.instance)
  if (f.categoryId) q.set('category_id', f.categoryId)
  if (f.documentTypeId) q.set('document_type_id', f.documentTypeId)
  if (f.judgeId) q.set('judge_id', f.judgeId)
  if (f.movable) q.set('is_movable_property', 'true')
  if (f.courtType === 'ADMINISTRATIVE') q.set('withCreated', 'true') // the site's own form sends it for administrative (docs/public-sud-api.md)
  return `/publications/list?${q}`
}

export interface ListPage {
  rows: RawPublication[]
  /** what the site says about the whole result, when it says (Spring-style `totalElements` / `totalPages`) */
  totalElements: number | null
  totalPages: number | null
  /** the site says this is the last page */
  last: boolean | null
}

const nonNeg = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/** A list answer read tolerantly; null when it is not a list at all. */
export function parseListPage(json: unknown): ListPage | null {
  if (!json || typeof json !== 'object') return null
  const j = json as Record<string, unknown>
  if (!Array.isArray(j.content)) return null
  return { rows: j.content as RawPublication[], totalElements: nonNeg(j.totalElements) ?? nonNeg(j.total_elements) ?? nonNeg(j.total), totalPages: nonNeg(j.totalPages) ?? nonNeg(j.total_pages), last: typeof j.last === 'boolean' ? j.last : null }
}

/** The site's three kinds of court («Суд тури»): the Supreme Court, the city / regional courts, the district courts. Only the court dictionary carries it (`level`). */
export type CourtLevel = 'SUPREME' | 'REGION' | 'DISTRICT'
export const COURT_LEVELS: ReadonlyArray<{ key: CourtLevel; label: string }> = [
  { key: 'SUPREME', label: 'Oliy sud' },
  { key: 'REGION', label: 'Shahar va viloyat sudlari' },
  { key: 'DISTRICT', label: 'Tuman sudlari' },
]
export interface FilterOption {
  id: string
  name: string
  /** courts only: the kind of court, when the site said */
  level?: CourtLevel
  /** the site's own code for the row (categories, document types) */
  code?: string
  /** after a merge: how many rows of the site carry this same name (the other ids are not sent: see `mergeDuplicates`) */
  merged?: number
}

/** the courts of one kind (all of them when no kind is chosen) */
export const courtsOfLevel = (courts: FilterOption[], level: string): FilterOption[] => (level ? courts.filter((c) => c.level === level) : courts)
/** @deprecated the court dictionary's rows are plain options */
export type CourtOption = FilterOption

/**
 * One of the site's dictionaries (`/publications/courts`, `/categories`, `/document_types`, `/judges/<court>`) read tolerantly: a list (or `{content: […]}`) of
 * `{ id, name: {uz, …} }`. The id is a uuid or a number, kept as a string; a row without one is skipped. Their exact shape could not be verified from the sandbox,
 * which is why the settings tool `filter catalog probe` saves what the site really sends.
 */
export function optionsOf(json: unknown): FilterOption[] {
  const arr = Array.isArray(json) ? json : json && typeof json === 'object' && Array.isArray((json as { content?: unknown }).content) ? (json as { content: unknown[] }).content : []
  const out: FilterOption[] = []
  for (const it of arr) {
    if (!it || typeof it !== 'object') continue
    const o = it as Record<string, unknown>
    const raw = typeof o.id === 'number' ? String(o.id) : typeof o.id === 'string' ? o.id.trim() : ''
    if (!DICT_ID_RE.test(raw)) continue
    const id = UUID_RE.test(raw) ? raw.toLowerCase() : raw
    const names = (o.name ?? o.names ?? o.court_names ?? o.title ?? o.full_name ?? o.fullName) as unknown
    const name = typeof names === 'string' ? names : names && typeof names === 'object' ? pick(names as Record<string, string>, ['uz', 'uz_cyr', 'ru', 'qq']) : ''
    // the site writes some names in Cyrillic and some in Latin, mixed in one list: the app shows Latin
    const lat = clean(uzCyrToLat(clean(name)).replace(/([oOgG])['‘’`´ʻʼ]/g, '$1ʻ').replace(/['‘’`´]/g, 'ʼ'))
    const lvl = typeof o.level === 'string' ? o.level.toUpperCase() : ''
    const code = typeof o.code === 'number' || typeof o.code === 'string' ? String(o.code).trim() : ''
    out.push({ id, name: lat || id, ...(code ? { code } : {}), ...(lvl === 'SUPREME' || lvl === 'REGION' || lvl === 'DISTRICT' ? { level: lvl as CourtLevel } : {}) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'uz'))
}
export const courtsOf = optionsOf

const nameKey = (n: string): string => n.toLowerCase().replace(/['‘’`´ʻʼ]/g, "'").replace(/\s+/g, ' ').trim()
/** the site's numeric code as a number for ordering («5», «105.1»: the +100 copies sort with their originals); unknown = last */
const codeRank = (c: string | undefined): number => {
  const n = Number.parseFloat(c ?? '')
  return Number.isFinite(n) ? (n >= 100 ? n - 100 : n) : 1e9
}

/**
 * The site lists many categories (and document types) TWICE or more: the same name under a second id, usually the code plus 100 («5» and «105» are both «Pudrat
 * shartnomasi yuzasidan»; 556 rows for economic cases are about 290 distinct names, and a name written once in Cyrillic and once in Latin is the same name).
 * Choosing one name should not mean choosing between copies, so rows with the same name (case, spacing and apostrophes ignored) become ONE option. Its id is the
 * row with the lowest code (the original, not the +100 copy); the others are only counted (`merged`). The list filter takes ONE id (several, comma-separated or
 * repeated, are refused: tested), and for the one pair checked on the live site both ids returned the same total, so sending one id loses nothing there. The
 * result is alphabetical.
 */
export function mergeDuplicates(options: FilterOption[]): FilterOption[] {
  const groups = new Map<string, FilterOption[]>()
  for (const o of options) {
    const k = nameKey(o.name)
    const g = groups.get(k)
    if (g) g.push(o)
    else groups.set(k, [o])
  }
  const out: FilterOption[] = []
  for (const g of groups.values()) {
    const raw = (o: FilterOption): number => (Number.isFinite(Number.parseFloat(o.code ?? '')) ? Number.parseFloat(o.code!) : 1e9)
    const first = [...g].sort((a, b) => codeRank(a.code) - codeRank(b.code) || raw(a) - raw(b))[0]! // the original code (5), not its +100 copy (105)
    out.push(g.length > 1 ? { ...first, merged: g.length } : first)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'uz'))
}

/**
 * Paths of the site's dictionaries (the ids that go into them are checked first). Verified against the live site (Dec 2026): the courts, categories and document
 * types are the SAME whatever the instance (an `instance` parameter changes nothing, tested), so none is sent; the courts differ by claim type only, and carry a
 * `level` (SUPREME / REGION / DISTRICT) that the site's own «Суд тури» choice narrows them by; the judges belong to one court.
 */
export const dictionaryPaths = {
  courts: (type: FilterSearch['courtType']): string => `/publications/courts?claim_type=${type}`,
  categories: (type: FilterSearch['courtType']): string => `/publications/categories?claim_type=${type}`,
  documentTypes: (): string => '/publications/document_types',
  judges: (courtId: string): string | null => (DICT_ID_RE.test(courtId) ? `/publications/judges/${courtId}` : null),
}

/** Everything the filter form can offer for a court type (and a court): each part is its own answer, so one that fails leaves the others. */
export interface FilterCatalog {
  courts: FilterOption[]
  categories: FilterOption[]
  documentTypes: FilterOption[]
  judges: FilterOption[]
  /** part → why it could not be read */
  errors: Partial<Record<'courts' | 'categories' | 'documentTypes' | 'judges', string>>
}

/**
 * What makes two searches «the same one»: every choice of the form (type, instance, court, category, document type, judge, dates, movable). The saved place of a
 * search is kept under this key, so a Iqtisodiy/Apellyatsiya search and a Fuqarolik/Birinchi one each continue from their OWN page.
 */
export function filterKey(f: FilterSearch): string {
  return [f.courtType, f.instance ?? '', (f.courtId ?? '').toLowerCase(), f.categoryId ?? '', f.documentTypeId ?? '', (f.judgeId ?? '').toLowerCase(), f.startDate ?? '', f.endDate ?? '', f.movable ? '1' : '0'].join('|')
}

/** Where a paused / failed / capped search stands, kept per `filterKey` (and on disk, so a restart does not forget it). */
export interface SavedPlace {
  key: string
  filter: FilterSearch
  /** the next page (0-based) to read */
  next: number
  rows: number
  added: number
  total: number | null
  pages: number | null
  startedAt: number
  savedAt: number
  /** the search was read to the END of the site's list (`next` is then 0 and meaningless): later runs may read only the newest pages (`newOnly`) */
  complete?: boolean
}

/** Sizes offered for a download batch («Yuklash qismi»): downloading 20 000 orders in one go is a decision for a night, not a click. */
export const BATCH_SIZES = [100, 250, 500, 1000, 2000] as const

/**
 * The list cut into parts like pages: part `part` (1-based) of `size` out of `total` orders. `from`/`to` are positions in the list as it is NOW (1-based, `to`
 * inclusive); `count` how many it holds. Orders that get downloaded leave the list, so the next press of the SAME part is the next batch.
 */
export function batchRange(total: number, size: number, part: number): { parts: number; part: number; from: number; to: number; count: number } {
  const sz = Math.max(1, Math.trunc(size))
  const parts = Math.max(1, Math.ceil(Math.max(0, total) / sz))
  const p = Math.min(Math.max(1, Math.trunc(part) || 1), parts)
  const from = (p - 1) * sz + 1
  const to = Math.min(total, p * sz)
  return { parts, part: p, from: Math.min(from, Math.max(total, 1)), to: Math.max(to, 0), count: Math.max(0, to - from + 1) }
}

/** The state of a filtered search (the server job, polled by the page). */
export type FilterSearchPhase = 'idle' | 'running' | 'done' | 'stopped' | 'error'
export interface FilterSearchState {
  phase: FilterSearchPhase
  filter: FilterSearch | null
  /** pages read so far, and how many there will be when the site said so (null = unknown) */
  page: number
  pages: number | null
  /** orders the site returned, and how many of them were NEW to this computer */
  rows: number
  added: number
  /** the site's total for these filters, when it said */
  total: number | null
  /** why it ended early (a block, a failure, the page cap) */
  note: string
  /** the page (0-based) a paused / failed / capped search would continue from; null when there is nothing to continue */
  resumeFrom: number | null
  startedAt: number
  finishedAt: number
  /** every search that can be continued, whatever the form shows now (newest first) */
  saved: SavedPlace[]
  /** every search that was read to the end of the site's list: «only the new pages» is possible for these (newest first) */
  completed: SavedPlace[]
}

/**
 * How many order files are downloaded AT ONCE (the person's setting, 1 by default = one at a time as always). Each download leaves through its own route (this machine or one
 * of the Cloudflare workers) and a route is never used by two at once and rests between its own downloads, so the pace the site sees from one address stays what it was; more
 * lanes just use more addresses. See docs/design-notes.md › «Parallel downloads».
 */
export const DOWNLOAD_LANES = { min: 1, max: 10, default: 1 } as const
export const clampDownloadLanes = (v: unknown): number => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(DOWNLOAD_LANES.max, Math.max(DOWNLOAD_LANES.min, n)) : DOWNLOAD_LANES.default
}
