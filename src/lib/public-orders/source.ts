import 'server-only'
import { chainFetch } from '@/lib/net/chain-fetch'
import { ordersDictPace, ordersFileSlot, ordersPace } from '@/lib/public-orders/pace'
import { assertNotWafBlocked, noteWafBlock, parseWafBlock, throwUpstreamFailure, wafMessage } from '@/lib/public-orders/waf'
import { fetchViaWorkers, pickWorker } from '@/lib/net/worker-fetch'
import { directRoute } from '@/lib/net/direct-route'
import { getCaptchaToken, PUBLIC_DOWNLOAD_CAPTCHA } from '@/lib/billing'
import { createRouteHealth, DIRECT, fetchOrderFileWith, type OrderFileDeps } from './order-file'
import { compactLegacy, dictionaryPaths, filterListPath, legacyRows, legacySearchPath, mergeDuplicates, optionsOf, orderFilePath, parseListPage, type FilterCatalog, type FilterSearch, type ListPage, type PublicCourtType, type RawPublication, type StoredOrder } from '@/core/public-orders'

/**
 * The public library's anonymous JSON API. By the owner's choice it is called DIRECTLY from this machine
 * (no worker redeploy needed; it is a public, anonymous API, so the only thing exposed is the machine's IP).
 * Set `PUBLIC_ORDERS_VIA_WORKERS=1` to route through the Cloudflare workers instead — that needs
 * cloudflare-worker/proxy.js (which already allows `adolatapi1.sud.uz`) redeployed.
 */

const PUBLIC_ORIGIN = 'https://public.sud.uz'
const BASE = process.env.PUBLIC_ORDERS_API || 'https://adolatapi1.sud.uz'
const DIRECT_LIST = process.env.PUBLIC_ORDERS_VIA_WORKERS !== '1'
const HEADERS = {
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://public.sud.uz',
  Referer: 'https://public.sud.uz/',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
}

async function fetchUpstream(path: string, opts: { timeoutMs: number; background: boolean; signal?: AbortSignal; dictionary?: boolean }): Promise<Response> {
  const url = BASE + path
  if (DIRECT_LIST) assertNotWafBlocked() // the firewall already refused us: do not make it worse
  await (opts.dictionary ? ordersDictPace(opts.signal) : ordersPace(opts.background ? 'background' : 'interactive', opts.signal)) // searches: one request every 10 s; the small dictionaries: one a second (an aborted caller leaves the queue)
  if (DIRECT_LIST) assertNotWafBlocked() // …and it may have been refused while this one waited
  if (DIRECT_LIST) return chainFetch(url, { headers: HEADERS, signal: opts.signal ? AbortSignal.any([AbortSignal.timeout(opts.timeoutMs), opts.signal]) : AbortSignal.timeout(opts.timeoutMs) })
  return fetchViaWorkers(url, {
    originKey: 'adolatapi1.sud.uz',
    headers: HEADERS,
    timeoutMs: opts.timeoutMs,
    maxAttempts: 2,
    hedgeMs: opts.timeoutMs, // idempotent, but a crawl should not double its own load: fail over, don't race
    priority: opts.background ? 'background' : 'interactive',
  })
}

// which routes rest after a failure that repeats, and the round robin over them: on globalThis (the routes and the job bundle apart see ONE memory)
const GR = globalThis as typeof globalThis & { __sudOrderRoutes?: { health: ReturnType<typeof createRouteHealth>; n: number } }
const routes = () => (GR.__sudOrderRoutes ??= { health: createRouteHealth(), n: 0 })

const realDeps: OrderFileDeps = {
  get health() { return routes().health },
  // PUBLIC_ORDERS_ROUTES=direct keeps «this machine first, always»; the default spreads the downloads over this machine and the workers
  rotate: process.env.PUBLIC_ORDERS_ROUTES === 'direct' ? undefined : () => routes().n++,
  getToken: (route) => getCaptchaToken(3, undefined, route === DIRECT ? directRoute(PUBLIC_ORIGIN) : route, PUBLIC_DOWNLOAD_CAPTCHA),
  download: async (pdfId, token, route) => {
    const path = orderFilePath(pdfId) // uuid → the library file, `old-…` → the pre-2024 file; nothing else is ever built
    if (!path) throw new Error('Fayl identifikatori notoʻgʻri')
    if (route === DIRECT) assertNotWafBlocked()
    // one download at a time PER ROUTE, the next one a short rest after this one is DONE (not a fixed 10 s from its start): lib/public-orders/pace › ordersFileSlot
    const release = await ordersFileSlot(route)
    try {
      if (route === DIRECT) assertNotWafBlocked()
      const url = `${BASE}${path}?recaptcha_token=${encodeURIComponent(token)}`
      // never race a duplicate: the first request spends the token
      const res =
        route === DIRECT
          ? await chainFetch(url, { headers: HEADERS, signal: AbortSignal.timeout(45_000), redirect: 'manual' })
          : await fetchViaWorkers(url, { originKey: 'adolatapi1.sud.uz', headers: HEADERS, timeoutMs: 45_000, maxAttempts: 1, hedgeMs: 45_000, priority: 'interactive', worker: route })
      const body = new Uint8Array(await res.arrayBuffer())
      if (!res.ok && route === DIRECT) {
        const waf = parseWafBlock(Buffer.from(body.subarray(0, 2000)).toString('utf8'))
        if (waf) {
          noteWafBlock(waf)
          throw new Error(wafMessage(waf))
        }
      }
      if (!res.ok) console.error(`[orders-file] ${route === DIRECT ? 'direct' : 'worker'} HTTP ${res.status}: ${Buffer.from(body.subarray(0, 200)).toString('utf8').replace(/\s+/g, ' ')}`)
      return { status: res.status, body }
    } finally {
      release()
    }
  },
  pick: pickWorker,
  // every worker in turn (not just the best two): parallel downloads leave from different addresses
  list: () => {
    const out: string[] = []
    for (let i = 0; i < 24; i++) {
      const w = pickWorker(out)
      if (!w || out.includes(w)) break
      out.push(w)
    }
    return out
  },
}

/**
 * The raw multipart-wrapped order file (see core/public-orders.ts → parseMultipartFile). public.sud.uz wants a captcha
 * token on the download; the retry/pinning rules live in order-file.ts.
 */
export async function fetchOrderFile(pdfId: string): Promise<Uint8Array> {
  return fetchOrderFileWith(pdfId, realDeps)
}

/** The slow upstream search for ONE case in ONE instance (~10 s). Only ever called from the background job. */
export async function searchCase(caseNumber: string, courtType: PublicCourtType, instance: string): Promise<RawPublication[]> {
  const qs = new URLSearchParams({ court_type: courtType, case_number: caseNumber, instance, size: '30', page: '0' })
  const res = await fetchUpstream(`/publications/list?${qs}`, { timeoutMs: 150_000, background: true })
  // a failure keeps what the site said (and the firewall's block page is told apart from a real error): lib/public-orders/waf
  if (!res.ok) await throwUpstreamFailure(res, `public.sud.uz search (${instance})`, `${caseNumber} ${courtType}/${instance}`, DIRECT_LIST)
  const json = (await res.json()) as { content?: RawPublication[] }
  if (!json || !Array.isArray(json.content)) throw new Error('public.sud.uz search: unexpected response shape')
  return json.content
}

/** One page of the site's FILTERED list (court, dates, instance): the same anonymous call the site's own form makes, paced like every other request to this API. */
export async function listFilteredPage(f: FilterSearch, page: number, signal?: AbortSignal): Promise<ListPage> {
  const res = await fetchUpstream(filterListPath(f, page), { timeoutMs: 150_000, background: true, signal })
  if (!res.ok) await throwUpstreamFailure(res, 'public.sud.uz list', `${f.courtType} sahifa ${page + 1}`, DIRECT_LIST)
  const p = parseListPage(await res.json().catch(() => null))
  if (!p) throw new Error('public.sud.uz list: unexpected response shape')
  return p
}

/** One of the site's dictionaries, as the JSON it sent. */
async function fetchDictionary(path: string, what: string): Promise<unknown> {
  const res = await fetchUpstream(path, { timeoutMs: 60_000, background: false, dictionary: true })
  if (!res.ok) await throwUpstreamFailure(res, `public.sud.uz ${what}`, path, DIRECT_LIST)
  return res.json().catch(() => null)
}

/** What the filter form can offer for a court type: courts, categories, document types, each read on its own (one that fails does not take the others). Judges: `listJudges`. */
export async function listFilterCatalog(type: FilterSearch['courtType']): Promise<FilterCatalog> {
  const out: FilterCatalog = { courts: [], categories: [], documentTypes: [], judges: [], errors: {} }
  const part = async (key: keyof FilterCatalog['errors'], path: string): Promise<void> => {
    try {
      out[key] = optionsOf(await fetchDictionary(path, key))
    } catch (e) {
      out.errors[key] = e instanceof Error ? e.message : 'oʻqib boʻlmadi'
    }
  }
  // the three at once (the dictionary pace spaces their starts by a second); duplicates under one name are merged
  await Promise.all([part('courts', dictionaryPaths.courts(type)), part('categories', dictionaryPaths.categories(type)), part('documentTypes', dictionaryPaths.documentTypes())])
  out.categories = mergeDuplicates(out.categories)
  out.documentTypes = mergeDuplicates(out.documentTypes)
  return out
}

/** The judges of one court (asked when a court is chosen, not before). */
export async function listJudges(courtId: string): Promise<FilterCatalog> {
  const out: FilterCatalog = { courts: [], categories: [], documentTypes: [], judges: [], errors: {} }
  const path = dictionaryPaths.judges(courtId)
  if (!path) return out
  try {
    out.judges = optionsOf(await fetchDictionary(path, 'judges'))
  } catch (e) {
    out.errors.judges = e instanceof Error ? e.message : 'oʻqib boʻlmadi'
  }
  return out
}

/**
 * The diagnostic, shown only when the lists could not be read: the three dictionaries asked once more and the SHAPE of each answer (status, top-level type, the first rows,
 * trimmed) as text. Three requests (about half a minute at the site's pace) and a hard stop, so it can never run on.
 */
export async function probeFilters(type: FilterSearch['courtType']): Promise<string> {
  const paths = [dictionaryPaths.courts(type), dictionaryPaths.categories(type), dictionaryPaths.documentTypes()]
  const lines: string[] = [`filter probe ${new Date().toISOString().slice(0, 10)} · ${type}`]
  const stop = Date.now() + 60_000
  for (const path of paths) {
    if (Date.now() > stop) {
      lines.push(`— ${path}: vaqt tugadi`)
      continue
    }
    try {
      const res = await fetchUpstream(path, { timeoutMs: 20_000, background: false, dictionary: true })
      const text = await res.text()
      let shape = ''
      try {
        const j = JSON.parse(text) as unknown
        const first = Array.isArray(j) ? j : j && typeof j === 'object' && Array.isArray((j as { content?: unknown }).content) ? (j as { content: unknown[] }).content : null
        shape = first ? `list of ${first.length}; first: ${JSON.stringify(first.slice(0, 2)).slice(0, 400)}` : `${Array.isArray(j) ? 'array' : typeof j}; ${JSON.stringify(j).slice(0, 400)}`
      } catch {
        shape = `not JSON: ${text.slice(0, 160).replace(/\s+/g, ' ')}`
      }
      lines.push(`${res.status} ${path}\n    ${shape}`)
    } catch (e) {
      lines.push(`ERR ${path}\n    ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`)
    }
  }
  return lines.join('\n')
}

/**
 * The same case in the PRE-2024 system («2024 dan avval»: a separate back end with numeric ids). One quick call, filtered by
 * `caseNumber` (an exact match, verified live), already compacted. Criminal cases live only here.
 */
export async function searchLegacyCase(caseNumber: string, courtType: PublicCourtType): Promise<StoredOrder[]> {
  const res = await fetchUpstream(legacySearchPath(courtType, caseNumber), { timeoutMs: 60_000, background: true })
  if (!res.ok) await throwUpstreamFailure(res, 'public.sud.uz (2024 gacha) search', `${caseNumber} ${courtType}/2024 gacha`, DIRECT_LIST)
  const json = await res.json().catch(() => null)
  if (!json || typeof json !== 'object') throw new Error('public.sud.uz (2024 gacha) search: unexpected response shape')
  return legacyRows(json).map((r) => compactLegacy(r, courtType)).filter((o): o is StoredOrder => !!o)
}
