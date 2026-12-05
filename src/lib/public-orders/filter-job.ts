import { compactPublication, filterKey, FILTER_HARD_MAX_PAGES, FILTER_MAX_PAGES, FILTER_RETRY_WAITS, isTransientUpstream, FILTER_PAGE_SIZE, type FilterSearch, type FilterSearchState, type ListPage, type SavedPlace, type StoredOrder } from '@/core/public-orders'

/**
 * «Filtr boʻyicha olish» as a SERVER job: the site's own filtered list (court, dates, instance) read page by page (100 rows each) at the safe pace of the court-orders
 * API, every order record not yet known is stored, and the orders then show in Qarorlar as «Yuklanmagan» (their files are fetched by the normal «Yuklash», which
 * spends the captchas). The list itself needs no captcha (docs/public-sud-api.md). One search at a time; a click starts it.
 *
 * PAUSE and CONTINUE: «Pauza» stops it AT ONCE (the request in flight, or the wait for its turn, is cancelled), and a paused search, one that failed (a block, a
 * timeout) and one that reached the page cap all keep their place, PER SEARCH (`filterKey`: type, instance, court, category, document type, judge, dates): the Iqtisodiy /
 * Apellyatsiya search and the Fuqarolik / Birinchi one each continue from their own page. The places are saved to disk after every page, so they survive a restart; «Davom
 * ettirish» goes on from that page with the counters kept. Records already stored are never stored twice (they are known by id), so a continued page costs nothing extra.
 *
 * Bounds, on purpose: at most `FILTER_MAX_PAGES` pages (6 000 rows) per RUN, because a search is a narrow question, not a copy of the library; reaching it is a pause
 * (continuing is a click), not an error. Pure orchestration over injected functions, tested without a network; the real one is `filterSearch()`.
 */

/** what is kept on disk between runs: one place per search */
export type FilterResume = SavedPlace

/** how many places are kept (the oldest go first) */
export const MAX_PLACES = 30

/** «only the new pages»: the run ends when this many pages IN A ROW brought nothing new (the site lists the newest first: what is new sits on the first page or two) */
export const NEW_ONLY_QUIET_PAGES = 2

export interface FilterDeps {
  /** one page of the site's list for these filters (throws with a readable reason on any failure; rejects with an AbortError when `signal` aborts) */
  page: (f: FilterSearch, page: number, signal: AbortSignal) => Promise<ListPage>
  /** the ids of the order records this computer already has */
  known: () => Promise<{ has(id: string): boolean; add(id: string): unknown }>
  /** append new records to the order store */
  store: (orders: StoredOrder[]) => Promise<void>
  /** every place that can be continued (the whole list, written after every change) */
  save: (places: FilterResume[]) => Promise<void>
  load: () => Promise<FilterResume[]>
  now?: () => number
  /** a rest that ends early when `signal` aborts (tests pass a quick one) */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

const fresh = (): FilterSearchState => ({ phase: 'idle', filter: null, page: 0, pages: null, rows: 0, added: 0, total: null, note: '', resumeFrom: null, startedAt: 0, finishedAt: 0, saved: [], completed: [] })
const restFor = (ms: number, signal: AbortSignal): Promise<void> =>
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
const isAbort = (e: unknown): boolean => !!e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError'

export function createFilterSearch(deps: FilterDeps) {
  const now = deps.now ?? Date.now
  const rest = deps.sleep ?? restFor
  let st: FilterSearchState = fresh()
  let ctl: AbortController | null = null
  let running: Promise<void> | null = null
  const places = new Map<string, FilterResume>()

  // the places kept by earlier runs (a paused search is still there after a restart)
  const ready: Promise<void> = deps
    .load()
    .then((list) => {
      for (const p of list) if (p && p.filter && typeof p.next === 'number' && !places.has(p.key)) places.set(p.key, p)
    })
    .catch(() => {})

  const list = (): FilterResume[] => [...places.values()].sort((a, b) => b.savedAt - a.savedAt)
  const persist = async (): Promise<void> => {
    while (places.size > MAX_PLACES) {
      const oldest = list().at(-1)
      if (!oldest) break
      places.delete(oldest.key)
    }
    await deps.save(list()).catch(() => {})
  }
  /** this search was read to the END of the list: remembered, so a later run may read only the newest pages */
  const markComplete = async (f: FilterSearch): Promise<void> => {
    const key = filterKey(f)
    const old = places.get(key)
    places.set(key, { key, filter: f, next: 0, rows: st.rows, added: st.added, total: st.total ?? old?.total ?? null, pages: st.pages ?? old?.pages ?? null, startedAt: st.startedAt, savedAt: now(), complete: true })
    await persist()
  }
  /** this search is at `next`: keep the place (or drop it when `next` is null) */
  const keep = async (f: FilterSearch, next: number | null): Promise<void> => {
    const key = filterKey(f)
    if (next === null) places.delete(key)
    else places.set(key, { key, filter: f, next, rows: st.rows, added: st.added, total: st.total, pages: st.pages, startedAt: st.startedAt, savedAt: now() })
    await persist()
  }

  /**
   * One page. When the SITE fails it for a moment (HTTP 5xx, a timeout, a dropped connection: «terminating connection due to administrator command» was the database restarting) it is asked
   * again after a rest of 30 s, 1, 2 and 4 minutes, with the reason and the countdown in the note; every ask is paced like any other request. A firewall refusal, a 4xx or anything
   * unexpected ends the run at once (as does the last failed try). Returns null when the person paused during a rest.
   */
  async function pageWithRetries(f: FilterSearch, page: number, c: AbortController): Promise<ListPage | null> {
    for (let attempt = 0; ; attempt++) {
      try {
        const p = await deps.page(f, page, c.signal)
        if (attempt > 0) st.note = ''
        return p
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        const wait = FILTER_RETRY_WAITS[attempt]
        if (c.signal.aborted || isAbort(e) || wait === undefined || !isTransientUpstream(msg)) throw e
        st.note = `Sayt ${page + 1}-sahifada xato berdi (${msg.replace(/^.*?(HTTP \d+).*$/, '$1').slice(0, 60)}). ${wait} soniyadan keyin qayta uriniladi (${attempt + 1}/${FILTER_RETRY_WAITS.length})`
        await rest(wait * 1000, c.signal)
        if (c.signal.aborted) return null
      }
    }
  }

  async function run(f: FilterSearch, from: number, c: AbortController, maxPages: number, newOnly = false): Promise<void> {
    let next = from
    let quiet = 0 // pages in a row that brought nothing new (only «newOnly» looks at it)
    // a «only the new pages» run never touches the search's «read to the end» record unless it ends on its own terms: a pause or a failure leaves it as it was
    const hold = async (n: number): Promise<void> => {
      if (newOnly) st.resumeFrom = null
      else await keep(f, n)
    }
    try {
      const known = await deps.known()
      for (let i = 0; i < maxPages; i++) {
        if (c.signal.aborted) break
        const page = from + i
        const p = await pageWithRetries(f, page, c)
        if (!p) break // paused while it rested
        next = page + 1
        st.page = next
        if (p.totalElements !== null) st.total = p.totalElements
        st.pages = p.totalPages ?? (p.totalElements !== null ? Math.ceil(p.totalElements / FILTER_PAGE_SIZE) : st.pages)
        const orders = p.rows.map((r) => compactPublication(r, f.courtType)).filter((o): o is StoredOrder => !!o)
        const fresh = orders.filter((o) => !known.has(o.id))
        for (const o of fresh) known.add(o.id)
        if (fresh.length) await deps.store(fresh)
        st.rows += p.rows.length
        st.added += fresh.length
        // The end of the list: an EMPTY or SHORT page, or the page count the site gave. NOT the site's own `last` flag: on the live site it is `true` on page 2 of an
        // 11-page result (verified), which ended searches after 200 rows and threw their place away.
        const lastPage = p.rows.length < FILTER_PAGE_SIZE || (p.totalPages !== null && next >= p.totalPages)
        if (lastPage) {
          // …and if the site's own total says there is more than was read, the search is NOT done: its place is kept so «Davom ettirish» can go on from here
          const more = st.total !== null && st.rows < st.total
          if (more) {
            st.note = `Sayt jami ${st.total} qator deydi, oʻqildi ${st.rows}. Qolganini «Davom ettirish» bilan oʻqing.`
            st.resumeFrom = next
            await keep(f, next)
            return
          }
          // the document-type filter is the one not verified on the live site (two real ids gave no rows): say so instead of an unexplained «0»
          if (st.rows === 0 && f.documentTypeId) st.note = 'Hujjat turi boʻyicha sayt qator qaytarmadi. Bu filtr saytda hali tasdiqlanmagan: uni olib tashlab qayta urinib koʻring.'
          st.resumeFrom = null // it reached the end: nothing to continue
          await markComplete(f)
          return
        }
        // «only the new pages»: the newest come first, so once pages in a row bring nothing new, everything behind them was read before: the run is done and the older pages are NOT read again
        if (newOnly) {
          quiet = fresh.length === 0 ? quiet + 1 : 0
          if (quiet >= NEW_ONLY_QUIET_PAGES) {
            st.resumeFrom = null
            st.note = `${st.added} ta yangi qaror topildi. Eski sahifalar qayta oʻqilmadi`
            await markComplete(f)
            return
          }
          if (i + 1 >= maxPages) {
            st.note = `${maxPages} sahifa oʻqildi, yangilari hali tugamadi. «Davom ettirish» yana ${maxPages} sahifa oʻqiydi`
            st.resumeFrom = next
            await keep(f, next) // many new pages: from here it is an ordinary search with a place
            return
          }
          continue
        }
        st.resumeFrom = next
        await keep(f, next) // the place is kept after every page
        if (i + 1 >= maxPages) st.note = `${maxPages} sahifa (${maxPages * FILTER_PAGE_SIZE} qator) oʻqildi va toʻxtadi. «Davom ettirish» yana ${maxPages} sahifa oʻqiydi; yoki sana, sud, instansiya bilan toraytiring`
      }
      if (c.signal.aborted) {
        st.phase = 'stopped'
        st.resumeFrom = next
        await hold(next)
      }
    } catch (e) {
      st.resumeFrom = next // the page that failed is the one to try again
      await hold(next)
      if (isAbort(e) || c.signal.aborted) st.phase = 'stopped'
      else {
        st.phase = 'error'
        st.note = e instanceof Error ? e.message : 'Qidirib boʻlmadi'
      }
    } finally {
      if (st.phase === 'running') st.phase = 'done'
      st.finishedAt = now()
      ctl = null
      running = null
    }
  }

  const begin = (f: FilterSearch, from: number, from_place: FilterResume | null, untilEnd = false, newOnly = false): void => {
    const c = new AbortController()
    ctl = c
    st = from_place
      ? { ...fresh(), phase: 'running', filter: f, page: from_place.next, pages: from_place.pages, rows: from_place.rows, added: from_place.added, total: from_place.total, resumeFrom: from_place.next, startedAt: from_place.startedAt }
      : { ...fresh(), phase: 'running', filter: f, startedAt: now() }
    running = run(f, from, c, untilEnd ? FILTER_HARD_MAX_PAGES : FILTER_MAX_PAGES, newOnly)
  }

  return {
    state: (): FilterSearchState => ({ ...st, filter: st.filter ? { ...st.filter } : null, saved: list().filter((p) => !p.complete), completed: list().filter((p) => !!p.complete) }),
    isRunning: (): boolean => st.phase === 'running',
    /** resolves when the places saved by earlier runs have been looked for */
    ready: (): Promise<void> => ready,
    /** a search from the first page (a saved place of the same search is replaced as it goes) */
    start(f: FilterSearch, opts?: { untilEnd?: boolean; newOnly?: boolean }): { ok: true } | { ok: false; error: string } {
      if (st.phase === 'running') return { ok: false, error: 'Qidiruv allaqachon ketmoqda' }
      // «only the new pages» needs this search to have been read to the end once: otherwise the first pages say nothing about the rest
      if (opts?.newOnly && !places.get(filterKey(f))?.complete) return { ok: false, error: 'Bu qidiruv hali oxirigacha oʻqilmagan: avval toʻliq oʻqing' }
      begin(f, 0, null, opts?.untilEnd, !!opts?.newOnly)
      return { ok: true }
    },
    /** go on from the saved place of this search (`f`), or, with none given, of the search shown now */
    resume(f?: FilterSearch, opts?: { untilEnd?: boolean }): { ok: true } | { ok: false; error: string } {
      if (st.phase === 'running') return { ok: false, error: 'Qidiruv allaqachon ketmoqda' }
      const key = f ? filterKey(f) : st.filter ? filterKey(st.filter) : ''
      const place = places.get(key)
      if (!place || place.complete) return { ok: false, error: 'Davom ettiriladigan qidiruv yoʻq' }
      begin(place.filter, place.next, place, opts?.untilEnd)
      return { ok: true }
    },
    /** pause: at once, the request in flight is cancelled and the place is kept */
    stop: (): void => {
      if (st.phase === 'running') ctl?.abort()
    },
    /** dismiss the finished report (the saved places stay) */
    clear: (): void => {
      if (st.phase === 'running') return
      st = fresh()
    },
    /** forget the saved place of one search */
    forget: async (key: string): Promise<void> => {
      if (st.phase === 'running' && st.filter && filterKey(st.filter) === key) return
      places.delete(key)
      if (st.filter && filterKey(st.filter) === key) st = fresh()
      await persist()
    },
    /** for tests: resolves when the running search has ended */
    settled: (): Promise<void> => running ?? Promise.resolve(),
  }
}
