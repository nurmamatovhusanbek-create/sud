import { compactPublication, FILTER_MAX_PAGES, FILTER_PAGE_SIZE, type FilterSearch, type FilterSearchState, type ListPage, type StoredOrder } from '@/core/public-orders'

/**
 * «Filtr boʻyicha olish» as a SERVER job: the site's own filtered list (court, dates, instance) read page by page (100 rows each) at the safe pace of the court-orders
 * API, every order record not yet known is stored, and the orders then show in Qarorlar as «Yuklanmagan» (their files are fetched by the normal «Yuklash», which
 * spends the captchas). The list itself needs no captcha (docs/public-sud-api.md). One search at a time; a click starts it.
 *
 * PAUSE and CONTINUE: «Pauza» stops it AT ONCE (the request in flight, or the wait for its turn, is cancelled), and a paused search, one that failed (a block, a
 * timeout) and one that reached the page cap all keep their place (`resumeFrom`, saved to disk after every page, so it survives a restart): «Davom ettirish» goes on from
 * that page with the counters kept. Records already stored are never stored twice (they are known by id), so a continued page costs nothing extra.
 *
 * Bounds, on purpose: at most `FILTER_MAX_PAGES` pages (6 000 rows) per RUN, because a search is a narrow question, not a copy of the library; reaching it is a pause
 * (continuing is a click), not an error. Pure orchestration over injected functions, tested without a network; the real one is `filterSearch()`.
 */

/** what is kept on disk between runs */
export interface FilterResume {
  filter: FilterSearch
  /** the next page (0-based) to read */
  next: number
  rows: number
  added: number
  total: number | null
  pages: number | null
  startedAt: number
}

export interface FilterDeps {
  /** one page of the site's list for these filters (throws with a readable reason on any failure; rejects with an AbortError when `signal` aborts) */
  page: (f: FilterSearch, page: number, signal: AbortSignal) => Promise<ListPage>
  /** the ids of the order records this computer already has */
  known: () => Promise<Set<string>>
  /** append new records to the order store */
  store: (orders: StoredOrder[]) => Promise<void>
  /** where a search stands (null = nothing to continue) */
  save: (r: FilterResume | null) => Promise<void>
  load: () => Promise<FilterResume | null>
  now?: () => number
}

const fresh = (): FilterSearchState => ({ phase: 'idle', filter: null, page: 0, pages: null, rows: 0, added: 0, total: null, note: '', resumeFrom: null, startedAt: 0, finishedAt: 0 })
const isAbort = (e: unknown): boolean => !!e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError'

export function createFilterSearch(deps: FilterDeps) {
  const now = deps.now ?? Date.now
  let st: FilterSearchState = fresh()
  let ctl: AbortController | null = null
  let running: Promise<void> | null = null

  // a search that was paused (or cut off by a restart) is still there to continue
  const ready: Promise<void> = deps
    .load()
    .then((r) => {
      if (r && st.phase === 'idle') st = { ...fresh(), phase: 'stopped', filter: r.filter, page: r.next, pages: r.pages, rows: r.rows, added: r.added, total: r.total, resumeFrom: r.next, startedAt: r.startedAt, note: 'Avvalgi qidiruv toʻxtatilgan: davom ettirish mumkin' }
    })
    .catch(() => {})

  const snapshot = (): FilterResume | null => (st.filter && st.resumeFrom !== null ? { filter: st.filter, next: st.resumeFrom, rows: st.rows, added: st.added, total: st.total, pages: st.pages, startedAt: st.startedAt } : null)

  async function run(f: FilterSearch, from: number, c: AbortController): Promise<void> {
    let next = from
    try {
      const known = await deps.known()
      for (let i = 0; i < FILTER_MAX_PAGES; i++) {
        if (c.signal.aborted) break
        const page = from + i
        const p = await deps.page(f, page, c.signal)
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
        const lastPage = p.last === true || p.rows.length < FILTER_PAGE_SIZE || (p.totalPages !== null && next >= p.totalPages)
        if (lastPage) {
          st.resumeFrom = null // it reached the end: nothing to continue
          return
        }
        st.resumeFrom = next
        await deps.save(snapshot()) // the place is kept after every page
        if (i + 1 >= FILTER_MAX_PAGES) st.note = `${FILTER_MAX_PAGES} sahifa (${FILTER_MAX_PAGES * FILTER_PAGE_SIZE} qator) oʻqildi va toʻxtadi. «Davom ettirish» yana ${FILTER_MAX_PAGES} sahifa oʻqiydi; yoki sana, sud, instansiya bilan toraytiring`
      }
      if (c.signal.aborted) {
        st.phase = 'stopped'
        st.resumeFrom = next
      }
    } catch (e) {
      st.resumeFrom = next // the page that failed is the one to try again
      if (isAbort(e) || c.signal.aborted) st.phase = 'stopped'
      else {
        st.phase = 'error'
        st.note = e instanceof Error ? e.message : 'Qidirib boʻlmadi'
      }
    } finally {
      if (st.phase === 'running') st.phase = 'done'
      st.finishedAt = now()
      await deps.save(snapshot()).catch(() => {}) // null when it reached the end: the file goes
      ctl = null
      running = null
    }
  }

  const begin = (f: FilterSearch, from: number, keep: FilterSearchState | null): void => {
    const c = new AbortController()
    ctl = c
    st = keep ? { ...keep, phase: 'running', note: '', finishedAt: 0 } : { ...fresh(), phase: 'running', filter: f, startedAt: now() }
    running = run(f, from, c)
  }

  return {
    state: (): FilterSearchState => ({ ...st, filter: st.filter ? { ...st.filter } : null }),
    isRunning: (): boolean => st.phase === 'running',
    /** resolves when a search saved by an earlier run has been looked for */
    ready: (): Promise<void> => ready,
    start(f: FilterSearch): { ok: true } | { ok: false; error: string } {
      if (st.phase === 'running') return { ok: false, error: 'Qidiruv allaqachon ketmoqda' }
      begin(f, 0, null)
      return { ok: true }
    },
    /** go on from where a paused / failed / capped search stopped */
    resume(): { ok: true } | { ok: false; error: string } {
      if (st.phase === 'running') return { ok: false, error: 'Qidiruv allaqachon ketmoqda' }
      if (!st.filter || st.resumeFrom === null) return { ok: false, error: 'Davom ettiriladigan qidiruv yoʻq' }
      begin(st.filter, st.resumeFrom, st)
      return { ok: true }
    },
    /** pause: at once, the request in flight is cancelled and the place is kept */
    stop: (): void => {
      if (st.phase === 'running') ctl?.abort()
    },
    /** forget the search (and its saved place) */
    clear: (): void => {
      if (st.phase === 'running') return
      st = fresh()
      void deps.save(null).catch(() => {})
    },
    /** for tests: resolves when the running search has ended */
    settled: (): Promise<void> => running ?? Promise.resolve(),
  }
}
