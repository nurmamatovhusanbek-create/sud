import 'server-only'
import { loadNative, resetNativeForTests } from './load'
import type { LibraryItem, StoredOrder } from '@/core/public-orders'

/**
 * The index of published orders in Rust (`native/orders`), seen from TypeScript. The module owns the order rows, the files on disk, the download log's view, the cleared and
 * the purged ids in compact memory; the app owns the FILES and feeds it what it reads. Every call crosses the module's memory as bytes (shard text in, JSON out).
 * `ordersIndex()` is null when the module cannot load: the callers (`lib/public-orders/store`, `pdf-store`, the library route) then use their plain TypeScript way.
 */

interface Exports {
  memory: WebAssembly.Memory
  ox_abi_version: () => number
  ox_alloc: (len: number) => number
  ox_free: (ptr: number, len: number) => void
  ox_out_ptr: () => number
  ox_reset: () => void
  ox_ingest_shard: (shard: number, ptr: number, len: number) => number
  ox_append_lines: (shard: number, ptr: number, len: number) => number
  ox_drop_shard: (shard: number) => void
  ox_dump: (offset: number, limit: number) => number
  ox_by_pdf: (ptr: number, len: number) => number
  ox_has_order: (ptr: number, len: number) => number
  ox_has_pdf: (ptr: number, len: number) => number
  ox_by_cases: (ptr: number, len: number) => number
  ox_search: (ptr: number, len: number) => number
  ox_files_diff: (a: number, al: number, b: number, bl: number) => number
  ox_files_set: (ptr: number, len: number) => number
  ox_files_del: (ptr: number, len: number) => void
  ox_files_page: (offset: number, limit: number) => number
  ox_files_unseen: () => number
  ox_history_clear: () => void
  ox_history_ingest: (ptr: number, len: number) => number
  ox_history_page: (offset: number, limit: number) => number
  ox_set_hidden: (ptr: number, len: number) => void
  ox_set_purged: (ptr: number, len: number) => void
  ox_stats: () => number
  ox_by_id: (ptr: number, len: number) => number
  ox_by_pdfs: (ptr: number, len: number) => number
  ox_cases_list: () => number
  ox_cases_with_orders: (ptr: number, len: number) => number
  ox_order_years: () => number
  ox_render_year: (year: number, ptr: number, len: number) => number
  ox_linked_pdfs: () => number
}

export const ABI_VERSION = 1
/** a page of a long list is asked in pieces this big */
export const PAGE = 5000

export interface SearchQuery {
  /** `normalizeCaseNumber(q)` and `fold(q)`: the query is prepared by the app, the haystacks by the module */
  qn: string
  ql: string
  searching: boolean
  status: string
  courtType: string
  instance: string
  partyCases?: readonly string[] | null
  offset: number
  limit: number
}
export interface SearchResult {
  total: number
  items: LibraryItem[]
  counts: { all: number; saved: number; gone: number; never: number; hidden: number }
  stored: number
  savedPdfs: number
}
export interface FileEntry { id: string; size: number; savedAt: number }
export interface HistoryEntry { pdfId: string; size: number; savedAt: number; name: string; via: 'download' | 'import' | 'seen' }
export interface IndexStats { orders: number; files: number; history: number; hidden: number; purged: number; pdf_ids: number; file_bytes: number; text_bytes: number; text_garbage: number }

const enc = new TextEncoder()
const dec = new TextDecoder()

export class OrdersIndex {
  /** moves with every `reset`: whoever remembers what it fed this index (a folder time, a log offset) forgets it when this moved */
  generation = 0
  /** moves with every change of what the index holds: a copy made from it (the list as objects) is good only while this stands */
  rev = 0
  /** what the callers remember about what they fed this index (shard signatures, a folder time, a log offset…). One bag per instance, so every copy of those modules sees the same. Cleared by `reset`. */
  slot: Record<string, unknown> = {}
  /** a call into the module failed (a trap): the module is not used any more, the callers go on without it */
  broken = false

  private x: Exports

  constructor(x: Exports) {
    this.x = x
    // every export is guarded: a trap inside the module leaves its state half done, so the first one retires it (`ordersIndex()` then answers null)
    const guarded: Record<string, unknown> = { memory: x.memory }
    for (const [k, v] of Object.entries(x)) {
      guarded[k] =
        typeof v === 'function'
          ? (...a: unknown[]) => {
              try {
                return (v as (...b: unknown[]) => unknown)(...a)
              } catch (e) {
                this.broken = true
                console.error(`[native] orders.wasm ${k} failed: ${e instanceof Error ? e.message : String(e)}: the plain way is used from now on`)
                throw e
              }
            }
          : v
    }
    this.x = guarded as unknown as Exports
  }

  private mem(): Uint8Array {
    return new Uint8Array(this.x.memory.buffer) // fetched every time: the memory may have grown (and moved) during a call
  }

  /** `bytes` written into the module's memory for the length of `f` */
  private withBytes<R>(bytes: Uint8Array, f: (ptr: number, len: number) => R): R {
    const len = bytes.length
    const ptr = this.x.ox_alloc(len)
    try {
      if (len) this.mem().set(bytes, ptr)
      return f(ptr, len)
    } finally {
      this.x.ox_free(ptr, len)
    }
  }

  private text(s: string): Uint8Array {
    return enc.encode(s)
  }

  /** the answer of the last call: `n` bytes of JSON text */
  private out(n: number): string {
    if (n < 0) throw new Error('orders index: no answer')
    const p = this.x.ox_out_ptr()
    return dec.decode(this.mem().subarray(p, p + n))
  }

  private json<T>(n: number): T {
    return JSON.parse(this.out(n)) as T
  }

  reset(): void {
    this.x.ox_reset()
    this.generation++
    this.rev++
    this.slot = {}
  }

  ingestShard(shard: number, bytes: Uint8Array): number {
    this.rev++
    return this.withBytes(bytes, (p, l) => this.x.ox_ingest_shard(shard, p, l))
  }
  appendLines(shard: number, bytes: Uint8Array): number {
    this.rev++
    return this.withBytes(bytes, (p, l) => this.x.ox_append_lines(shard, p, l))
  }
  dropShard(shard: number): void {
    this.rev++
    this.x.ox_drop_shard(shard)
  }

  /** every order (not purged) in list order, in pieces */
  *dump(): Generator<StoredOrder[]> {
    for (let offset = 0; ; offset += PAGE) {
      const page = this.json<StoredOrder[]>(this.x.ox_dump(offset, PAGE))
      if (!page.length) return
      yield page
      if (page.length < PAGE) return
    }
  }

  allOrders(): StoredOrder[] {
    const out: StoredOrder[] = []
    for (const page of this.dump()) for (const o of page) out.push(o)
    return out
  }

  byPdf(pdfLower: string): StoredOrder | undefined {
    const n = this.withBytes(this.text(pdfLower), (p, l) => this.x.ox_by_pdf(p, l))
    return n < 0 ? undefined : this.json<StoredOrder>(n)
  }
  hasOrder(id: string): boolean {
    return this.withBytes(this.text(id), (p, l) => this.x.ox_has_order(p, l)) === 1
  }
  hasPdf(pdfLower: string): boolean {
    return this.withBytes(this.text(pdfLower), (p, l) => this.x.ox_has_pdf(p, l)) === 1
  }
  byCases(cases: Iterable<string>): StoredOrder[] {
    const n = this.withBytes(this.text([...cases].join('\n')), (p, l) => this.x.ox_by_cases(p, l))
    return this.json<StoredOrder[]>(n)
  }

  byId(id: string): StoredOrder | undefined {
    const n = this.withBytes(this.text(id), (p, l) => this.x.ox_by_id(p, l))
    return n < 0 ? undefined : this.json<StoredOrder>(n)
  }
  /** every order (not purged) whose file id is one of these (lower case) */
  byPdfs(ids: Iterable<string>): StoredOrder[] {
    return this.json<StoredOrder[]>(this.withBytes(this.text([...ids].join('\n')), (p, l) => this.x.ox_by_pdfs(p, l)))
  }
  /** the distinct cases of the orders in list order: [case number, court type, has a downloaded file] */
  casesList(): Array<[string, string, boolean]> {
    return this.json<Array<[string, string, boolean]>>(this.x.ox_cases_list())
  }
  /** of these cases the ones that have an order with a file id */
  casesWithOrders(cases: readonly string[]): Set<string> {
    if (!cases.length) return new Set()
    const out = this.withBytes(this.text(cases.join('\n')), (p, l) => this.out(this.x.ox_cases_with_orders(p, l)))
    return new Set(out ? out.split('\n') : [])
  }
  /** [year, lines] of the backup's `orders:<yy>` buckets (orders with a file id), ascending */
  orderYears(): Array<[number, number]> {
    return this.json<Array<[number, number]>>(this.x.ox_order_years())
  }
  /** the bytes of one `orders:<yy>` bucket; `extra` = [key, line] the app adds among the orders' lines */
  renderYear(year: number, extra: ReadonlyArray<readonly [string, string]>): Uint8Array {
    const n = this.withBytes(this.text(JSON.stringify(extra)), (p, l) => this.x.ox_render_year(year, p, l))
    if (n < 0) throw new Error('orders index: extra lines refused')
    const p = this.x.ox_out_ptr()
    return this.mem().slice(p, p + n) // a copy: the answer buffer is reused by the next call
  }
  /** the file ids on disk that an order carries, sorted */
  linkedPdfs(): string[] {
    const out = this.out(this.x.ox_linked_pdfs())
    return out ? out.split('\n') : []
  }

  search(q: SearchQuery): SearchResult {
    const body = JSON.stringify({ ...q, partyCases: q.partyCases ? [...q.partyCases] : null })
    const n = this.withBytes(this.text(body), (p, l) => this.x.ox_search(p, l))
    return this.json<SearchResult>(n)
  }

  /** the ids (lower case) of the PDFs in the folder: the ones to look at (new, or in `redo`) come back; saved files that are not in the list are forgotten */
  filesDiff(names: readonly string[], redo: readonly string[]): string[] {
    this.rev++
    const need = this.withBytes(this.text(names.join('\n')), (a, al) =>
      this.withBytes(this.text(redo.join('\n')), (b, bl) => this.out(this.x.ox_files_diff(a, al, b, bl))),
    )
    return need ? need.split('\n') : []
  }
  filesSet(entries: readonly FileEntry[]): void {
    this.rev++
    for (let i = 0; i < entries.length; i += PAGE) {
      const part = entries.slice(i, i + PAGE)
      const n = this.withBytes(this.text(JSON.stringify(part)), (p, l) => this.x.ox_files_set(p, l))
      if (n < 0) throw new Error('orders index: files_set refused')
    }
  }
  filesDel(ids: readonly string[]): void {
    this.rev++
    if (ids.length) this.withBytes(this.text(ids.join('\n')), (p, l) => this.x.ox_files_del(p, l))
  }
  *files(): Generator<FileEntry[]> {
    for (let offset = 0; ; offset += PAGE) {
      const page = this.json<FileEntry[]>(this.x.ox_files_page(offset, PAGE))
      if (!page.length) return
      yield page
      if (page.length < PAGE) return
    }
  }
  filesUnseen(): FileEntry[] {
    return this.json<FileEntry[]>(this.x.ox_files_unseen())
  }

  historyClear(): void {
    this.rev++
    this.x.ox_history_clear()
  }
  historyIngest(bytes: Uint8Array): number {
    this.rev++
    return this.withBytes(bytes, (p, l) => this.x.ox_history_ingest(p, l))
  }
  *history(): Generator<HistoryEntry[]> {
    for (let offset = 0; ; offset += PAGE) {
      const page = this.json<HistoryEntry[]>(this.x.ox_history_page(offset, PAGE))
      if (!page.length) return
      yield page
      if (page.length < PAGE) return
    }
  }

  setHidden(ids: Iterable<string>): void {
    this.rev++
    this.withBytes(this.text([...ids].join('\n')), (p, l) => this.x.ox_set_hidden(p, l))
  }
  setPurged(ids: Iterable<string>): void {
    this.rev++
    this.withBytes(this.text([...ids].join('\n')), (p, l) => this.x.ox_set_purged(p, l))
  }

  stats(): IndexStats {
    return this.json<IndexStats>(this.x.ox_stats())
  }
}

/** one module instance per process, kept on `globalThis` so that a second copy of these files (a dev-server reload) does not build a second index */
const G = globalThis as typeof globalThis & { __sudOrdersIndex?: { index: OrdersIndex | null } }

/** the index, or null when the module cannot be used (then every caller does it the plain way). One per process. */
export function ordersIndex(): OrdersIndex | null {
  if (!G.__sudOrdersIndex) {
    const inst = loadNative('orders')
    let ok: OrdersIndex | null = null
    if (inst) {
      const x = inst.exports as unknown as Exports
      ok = x.ox_abi_version?.() === ABI_VERSION ? new OrdersIndex(x) : null
      if (!ok) console.error('[native] orders.wasm: unknown ABI version: the plain way is used')
    }
    G.__sudOrdersIndex = { index: ok }
  }
  const h = G.__sudOrdersIndex.index
  return h && !h.broken ? h : null
}

/** Test hook: forget the instance (a different `SUD_NATIVE`). */
export function resetOrdersIndexForTests(): void {
  delete G.__sudOrdersIndex
  resetNativeForTests() // a module that trapped is not used again: the next index gets a new instance
}
