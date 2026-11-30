import { compactPublication, FILTER_MAX_PAGES, FILTER_PAGE_SIZE, type FilterSearch, type FilterSearchState, type ListPage, type StoredOrder } from '@/core/public-orders'

/**
 * «Filtr boʻyicha olish» as a SERVER job: the site's own filtered list (court, dates, instance) read page by page (100 rows each) at the safe pace of the court-orders
 * API, every order record not yet known is stored, and the orders then show in Qarorlar as «Yuklanmagan» (their files are fetched by the normal «Yuklash», which
 * spends the captchas). The list itself needs no captcha (docs/public-sud-api.md). One search at a time; a click starts it; it can be stopped.
 *
 * Bounds, on purpose: at most `FILTER_MAX_PAGES` pages (6 000 rows) per search, because a search is a narrow question, not a copy of the library; a failure (a firewall block,
 * a timeout) ends it with the reason and what was already stored stays. Pure orchestration over injected functions, tested without a network; the real one is `filterSearch()`.
 */

export interface FilterDeps {
  /** one page of the site's list for these filters (throws with a readable reason on any failure) */
  page: (f: FilterSearch, page: number) => Promise<ListPage>
  /** the ids of the order records this computer already has */
  known: () => Promise<Set<string>>
  /** append new records to the order store */
  store: (orders: StoredOrder[]) => Promise<void>
  now?: () => number
}

const fresh = (): FilterSearchState => ({ phase: 'idle', filter: null, page: 0, pages: null, rows: 0, added: 0, total: null, note: '', startedAt: 0, finishedAt: 0 })

export function createFilterSearch(deps: FilterDeps) {
  const now = deps.now ?? Date.now
  let st: FilterSearchState = fresh()
  let stopFlag = false
  let running: Promise<void> | null = null

  async function run(f: FilterSearch): Promise<void> {
    try {
      const known = await deps.known()
      for (let page = 0; page < FILTER_MAX_PAGES; page++) {
        if (stopFlag) {
          st.phase = 'stopped'
          return
        }
        const p = await deps.page(f, page)
        st.page = page + 1
        if (p.totalElements !== null) st.total = p.totalElements
        st.pages = p.totalPages ?? (p.totalElements !== null ? Math.ceil(p.totalElements / FILTER_PAGE_SIZE) : st.pages)
        const orders = p.rows.map((r) => compactPublication(r, f.courtType)).filter((o): o is StoredOrder => !!o)
        const fresh = orders.filter((o) => !known.has(o.id))
        for (const o of fresh) known.add(o.id)
        if (fresh.length) await deps.store(fresh)
        st.rows += p.rows.length
        st.added += fresh.length
        const lastPage = p.last === true || p.rows.length < FILTER_PAGE_SIZE || (p.totalPages !== null && page + 1 >= p.totalPages)
        if (lastPage) return
        if (page + 1 >= FILTER_MAX_PAGES) st.note = `${FILTER_MAX_PAGES} sahifada (${FILTER_MAX_PAGES * FILTER_PAGE_SIZE} qator) toʻxtadi: sana, sud yoki instansiya bilan toraytiring va yana qidiring`
      }
    } catch (e) {
      st.phase = 'error'
      st.note = e instanceof Error ? e.message : 'Qidirib boʻlmadi'
    } finally {
      if (st.phase === 'running') st.phase = 'done'
      st.finishedAt = now()
      running = null
    }
  }

  return {
    state: (): FilterSearchState => ({ ...st, filter: st.filter ? { ...st.filter } : null }),
    isRunning: (): boolean => st.phase === 'running',
    start(f: FilterSearch): { ok: true } | { ok: false; error: string } {
      if (st.phase === 'running') return { ok: false, error: 'Qidiruv allaqachon ketmoqda' }
      stopFlag = false
      st = { ...fresh(), phase: 'running', filter: f, startedAt: now() }
      running = run(f)
      return { ok: true }
    },
    stop: (): void => {
      if (st.phase === 'running') stopFlag = true
    },
    clear: (): void => {
      if (st.phase !== 'running') st = fresh()
    },
    /** for tests: resolves when the running search has ended */
    settled: (): Promise<void> => running ?? Promise.resolve(),
  }
}
