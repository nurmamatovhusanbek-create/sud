import 'server-only'
import { createFilterSearch } from './filter-job'
import { listFilteredPage } from './source'
import { allOrders, appendOrders } from './store'

type Job = ReturnType<typeof createFilterSearch>
const g = globalThis as unknown as { __sudFilterSearch?: Job }

/** The one filtered search of this server (on `globalThis`: a route bundle and the presence route must see the same one). */
export const filterSearch = (): Job =>
  (g.__sudFilterSearch ??= createFilterSearch({
    page: listFilteredPage,
    known: async () => new Set((await allOrders()).map((o) => o.id)),
    store: appendOrders,
  }))

export const filterSearchRunning = (): boolean => !!g.__sudFilterSearch?.isRunning()
