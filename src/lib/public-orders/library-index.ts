import 'server-only'
import { fold, normalizeCaseNumber, type LibraryQuery } from '@/core/public-orders'
import type { OrdersIndex, SearchResult } from '@/lib/native/orders-index'
import { hiddenEpoch, readHidden } from './hidden-store'
import { syncFilesIndex, syncHistoryIndex } from './pdf-store'
import { ordersIndexReady } from './store'

/**
 * The Qarorlar page answered by the Rust index (native/orders): the shards, the file table, the download log and the cleared ids are brought up to date (each one reads only
 * what changed) and the index does the search, the counts, the order and the page. `null` = the module is not there: the route then does it the plain way (`searchLibrary`).
 */

export interface LibraryNative extends SearchResult {
  /** where the time went, ms */
  lap: { orders: number; files: number; log: number; search: number }
}

export async function libraryNative(opts: LibraryQuery): Promise<LibraryNative | null> {
  const t0 = performance.now()
  const ix = await ordersIndexReady()
  if (!ix) return null
  const t1 = performance.now()
  const hidden = await readHidden() // (also tells «the data folder changed»)
  await syncFilesIndex(ix)
  const t2 = performance.now()
  if (ix.slot.hiddenEpoch !== hiddenEpoch()) {
    ix.setHidden(hidden)
    ix.slot.hiddenEpoch = hiddenEpoch()
  }
  await syncHistoryIndex(ix)
  const t3 = performance.now()
  const r = ix.search({
    qn: normalizeCaseNumber(opts.q),
    ql: fold(opts.q),
    searching: !!opts.q.trim(),
    status: opts.status,
    courtType: opts.courtType ?? '',
    instance: opts.instance ?? '',
    partyCases: opts.partyCases ? [...opts.partyCases] : null,
    offset: opts.offset,
    limit: Math.max(1, opts.limit),
  })
  return { ...r, lap: { orders: t1 - t0, files: t2 - t1, log: t3 - t2, search: performance.now() - t3 } }
}

/** the index with the orders AND the files on disk brought up to date (for the readers that need «is it downloaded»); null = the module is not there */
export async function indexWithFiles(): Promise<OrdersIndex | null> {
  const ix = await ordersIndexReady()
  if (!ix) return null
  await syncFilesIndex(ix)
  return ix
}
