import 'server-only'
import fs from 'node:fs/promises'
import path from 'node:path'
import { normalizeCaseNumber, sortOrders, type CaseCheck, type StoredOrder } from '@/core/public-orders'
import { dataDir, lastRestore } from './data-dir'
import { currentBackup, scheduleMetaBackup } from './meta-backup-runner'
import { activePurged, readPurged, withoutPurged } from './purged-store'
import type { OrdersCacheStats } from './types'
import { ordersIndex, type OrdersIndex } from '@/lib/native/orders-index'

export { dataDir }

/**
 * The local index of published orders: append-only JSONL, sharded by a hash of the case number so
 * a lookup reads ONE small file instead of everything. Lives on the operator's disk OUTSIDE the project
 * (see data-dir.ts) and is NEVER deleted by the app: rebuilding it costs ~10 s per case, so it is only
 * added to and updated. A re-fetched order or a re-checked case simply appends a newer line; a read keeps the
 * last copy of each order id / case number.
 */

export const SHARDS = 512

/** FNV-1a over the normalised case number → shard 0..511 */
export function shardOf(caseNumber: string): number {
  let h = 0x811c9dc5
  for (const ch of normalizeCaseNumber(caseNumber)) {
    h ^= ch.charCodeAt(0)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h % SHARDS
}

const shardFile = (n: number) => path.join(dataDir(), 'shards', `${n.toString(16).padStart(3, '0')}.jsonl`)

// one writer at a time: two appends to the same file must not interleave
let chain: Promise<unknown> = Promise.resolve()
const serial = <T,>(job: () => Promise<T>): Promise<T> => {
  const run = chain.then(job, job)
  chain = run.catch(() => undefined)
  return run
}

export function appendOrders(orders: StoredOrder[]): Promise<void> {
  if (!orders.length) return Promise.resolve()
  return serial(async () => {
    const byShard = new Map<number, string[]>()
    for (const o of orders) {
      const n = shardOf(o.caseNumber)
      const lines = byShard.get(n) ?? []
      lines.push(JSON.stringify(o))
      byShard.set(n, lines)
    }
    await fs.mkdir(path.join(dataDir(), 'shards'), { recursive: true, mode: 0o700 })
    for (const [n, lines] of byShard) {
      await fs.appendFile(shardFile(n), lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 })
      touched.add(path.basename(shardFile(n)))
    }
    epoch++ // allOrders() then looks at just these shards, not all of them
    scheduleMetaBackup()
  })
}

/** Every stored order of one case, oldest instance first. */
export async function lookupOrders(caseNumber: string): Promise<StoredOrder[]> {
  const key = normalizeCaseNumber(caseNumber)
  if (!key) return []
  let text: string
  try {
    text = await fs.readFile(shardFile(shardOf(key)), 'utf8')
  } catch {
    return []
  }
  const byId = new Map<string, StoredOrder>()
  for (const line of text.split('\n')) {
    if (!line || !line.includes(key)) continue // cheap pre-filter before parsing
    try {
      const o = JSON.parse(line) as StoredOrder
      if (o.caseNumber === key) byId.set(o.id, o)
    } catch {
      /* a half-written last line — ignore */
    }
  }
  return sortOrders(await withoutPurged([...byId.values()]))
}

// ---- per-case check records (core/public-orders → CaseCheck) ------------------------------------
// Lets the UI tell «none published» from «never checked», and the policy skip what is already known.

const checkedFile = () => path.join(dataDir(), 'checked.jsonl')
let checkedCache: Map<string, CaseCheck> | null = null

/**
 * Records written by an older version of the app (or a hand-edited file) may lack fields; a record that cannot be
 * trusted is treated as «never checked» rather than crashing every reader.
 */
function normalizeCheck(raw: unknown): CaseCheck | null {
  const r = raw as Partial<CaseCheck> | null
  if (!r || typeof r.caseNumber !== 'string' || !r.caseNumber || typeof r.at !== 'string' || Number.isNaN(Date.parse(r.at))) return null
  return {
    caseNumber: normalizeCaseNumber(r.caseNumber),
    at: r.at,
    sig: typeof r.sig === 'string' ? r.sig : '',
    seen: Array.isArray(r.seen) ? r.seen.filter((x): x is string => typeof x === 'string') : [],
    misses: typeof r.misses === 'number' && r.misses >= 0 ? r.misses : 0,
    error: typeof r.error === 'string' && r.error ? r.error : undefined,
  }
}

async function loadChecked(): Promise<Map<string, CaseCheck>> {
  if (checkedCache) return checkedCache
  const m = new Map<string, CaseCheck>()
  try {
    for (const line of (await fs.readFile(checkedFile(), 'utf8')).split('\n')) {
      if (!line) continue
      try {
        const c = normalizeCheck(JSON.parse(line))
        if (c) m.set(c.caseNumber, c) // last write wins
      } catch { /* torn line */ }
    }
  } catch { /* first run */ }
  checkedCache = m
  return m
}

/** Every check record (the last one of each case): what the bot is told about «checked, nothing published». */
export async function allChecked(): Promise<CaseCheck[]> {
  return [...(await loadChecked()).values()]
}

export async function getChecked(caseNumber: string): Promise<CaseCheck | null> {
  return (await loadChecked()).get(normalizeCaseNumber(caseNumber)) ?? null
}

export async function markChecked(c: CaseCheck): Promise<void> {
  const m = await loadChecked()
  const rec = { ...c, caseNumber: normalizeCaseNumber(c.caseNumber) }
  m.set(rec.caseNumber, rec)
  await serial(async () => {
    await fs.mkdir(dataDir(), { recursive: true, mode: 0o700 })
    await fs.appendFile(checkedFile(), JSON.stringify(rec) + '\n', { encoding: 'utf8', mode: 0o600 }) // private to this user
    scheduleMetaBackup()
  })
}

/** Test hook: forget the in-memory cache (the file stays). */
export function resetCheckedCache(): void {
  checkedCache = null
  resetOrdersMemo()
}

// ---- every stored order, for the Qarorlar search ------------------------------------------------

/**
 * What the last `allOrders()` built. A page load used to stat every shard file (up to 512) and re-read ALL of them after any append, on every request, and a
 * download job moves the list after every order: on Windows (antivirus, NTFS) every file touched costs milliseconds, so the page slowed with the archive.
 * Now: the app's own writes (`appendOrders`) say which shard changed (`epoch`, `touched`), so a request after one append stats and re-reads THAT shard only;
 * with nothing written, a request touches no file at all; and once a minute the whole folder is checked again (a file changed by hand, a restore from outside).
 */
interface ShardMemo { sig: string; rows: StoredOrder[] }
let allMemo: { dir: string; purgeSig: string; checkedAt: number; epoch: number; orders: StoredOrder[] } | null = null
const shardMemo = new Map<string, ShardMemo>()
let epoch = 0
const touched = new Set<string>()
const REVALIDATE_MS = 60_000

/** Test hook and «the folder was changed from outside»: the next read looks at every shard again. */
export function resetOrdersMemo(): void {
  allMemo = null
  shardMemo.clear()
  touched.clear()
  ordersIndex()?.reset() // forgets what was fed to it too (the shard signatures live in its `slot`)
}

async function readShard(shards: string, name: string): Promise<ShardMemo | null> {
  const f = path.join(shards, name)
  const st = await fs.stat(f).catch(() => null)
  if (!st) return null
  const sig = `${st.size}:${st.mtimeMs}`
  const old = shardMemo.get(name)
  if (old?.sig === sig) return old
  let text = ''
  try {
    text = await fs.readFile(f, 'utf8')
  } catch { return null }
  const rows: StoredOrder[] = []
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const o = JSON.parse(line) as StoredOrder
      if (o && typeof o.id === 'string' && typeof o.caseNumber === 'string') rows.push(o)
    } catch { /* torn last line */ }
  }
  const m = { sig, rows }
  shardMemo.set(name, m)
  return m
}

// ---- the Rust index (native/orders): the same bookkeeping as `allOrders` below, but the ROWS live in the module's compact memory, not in the JS heap ---------------------------

interface NativeSync { dir: string; gen: number; sigs: Map<string, string>; purgedKey: object | null; purgedSize: number; checkedAt: number; epoch: number }
const getSync = (ix: OrdersIndex): NativeSync | null => (ix.slot.orders as NativeSync | undefined) ?? null
const setSync = (ix: OrdersIndex, v: NativeSync | null): void => {
  if (v) ix.slot.orders = v
  else delete ix.slot.orders
}
const shardNo = (name: string): number => parseInt(name.slice(0, 3), 16)

/**
 * Make the index equal to the shards on disk, doing as little as `allOrders` does: with nothing written no file is touched; after the app's own append only that shard is read
 * again; once a minute the whole folder is looked at (a file changed by hand, a restore from outside).
 */
let nativeChain: Promise<unknown> = Promise.resolve()
/** one sync at a time: two reads of the same shard must not land in the other order */
function syncNative(ix: OrdersIndex): Promise<void> {
  const run = nativeChain.then(() => syncNativeNow(ix))
  nativeChain = run.catch(() => undefined)
  return run
}

async function syncNativeNow(ix: OrdersIndex): Promise<void> {
  scheduleMetaBackup({ ifStale: true })
  const dir = dataDir()
  const shards = path.join(dir, 'shards')
  const purgedAll = await readPurged()
  const purged = await activePurged()
  const now = Date.now()
  const ep = epoch
  let st = getSync(ix)
  if (st && (st.dir !== dir || st.gen !== ix.generation)) {
    ix.reset()
    st = null
  }
  const fresh = !!st && now - st.checkedAt < REVALIDATE_MS
  const purgeChanged = !st || st.purgedKey !== purgedAll || st.purgedSize !== purged.size
  if (st && fresh && st.epoch === ep && !purgeChanged) return
  if (!st) {
    st = { dir, gen: ix.generation, sigs: new Map(), purgedKey: null, purgedSize: -1, checkedAt: 0, epoch: ep }
    setSync(ix, st)
  }
  let names: string[]
  if (fresh) {
    names = [...touched]
    touched.clear()
  } else {
    try {
      names = (await fs.readdir(shards)).filter((n) => n.endsWith('.jsonl')).sort()
    } catch {
      for (const n of st.sigs.keys()) ix.dropShard(shardNo(n))
      st.sigs.clear()
      touched.clear()
      Object.assign(st, { checkedAt: now, epoch: ep })
      if (purgeChanged) ix.setPurged(purged.keys())
      st.purgedKey = purgedAll
      st.purgedSize = purged.size
      return
    }
    for (const k of [...st.sigs.keys()]) {
      if (!names.includes(k)) {
        ix.dropShard(shardNo(k))
        st.sigs.delete(k)
      }
    }
    touched.clear()
  }
  for (const n of names) {
    const f = path.join(shards, n)
    const fst = await fs.stat(f).catch(() => null)
    if (!fst) {
      if (st.sigs.delete(n)) ix.dropShard(shardNo(n))
      continue
    }
    const sig = `${fst.size}:${fst.mtimeMs}`
    if (st.sigs.get(n) === sig) continue
    let bytes: Uint8Array
    try {
      bytes = await fs.readFile(f)
    } catch {
      ix.dropShard(shardNo(n))
      st.sigs.delete(n)
      continue
    }
    ix.ingestShard(shardNo(n), bytes)
    st.sigs.set(n, sig)
  }
  if (purgeChanged) ix.setPurged(purged.keys())
  st.purgedKey = purgedAll
  st.purgedSize = purged.size
  st.checkedAt = fresh ? st.checkedAt : now
  st.epoch = ep
}

/** the index, brought up to date; null when the module is not there (the plain way is used then) */
export async function ordersIndexReady(): Promise<OrdersIndex | null> {
  const ix = ordersIndex()
  if (!ix) return null
  await syncNative(ix)
  return ix
}

/** the whole list as objects, for the few readers that want ALL of it (a backup, a purge, a restore…): built when asked, dropped a little after the last ask, so the heap holds it only while it is used */
interface ArrayCopy { rev: number; orders: StoredOrder[]; timer: ReturnType<typeof setTimeout> | null }
const ARRAY_KEEP_MS = 30_000
function materialize(ix: OrdersIndex): StoredOrder[] {
  let a = ix.slot.asArray as ArrayCopy | undefined
  if (!a || a.rev !== ix.rev) {
    if (a?.timer) clearTimeout(a.timer)
    a = { rev: ix.rev, orders: ix.allOrders(), timer: null }
    ix.slot.asArray = a
  }
  const mine = a
  if (mine.timer) clearTimeout(mine.timer)
  mine.timer = setTimeout(() => {
    if (ix.slot.asArray === mine) delete ix.slot.asArray
  }, ARRAY_KEEP_MS)
  mine.timer.unref?.()
  return mine.orders
}

/** One order by its id. */
export async function orderById(id: string): Promise<StoredOrder | undefined> {
  const ix = await ordersIndexReady()
  if (ix) return ix.byId(id)
  return (await allOrders()).find((o) => o.id === id)
}

/** Every order whose file id is in this set (lower case). */
export async function ordersOfPdfs(ids: ReadonlySet<string>): Promise<StoredOrder[]> {
  const ix = await ordersIndexReady()
  if (ix) return ix.byPdfs(ids)
  return (await allOrders()).filter((o) => o.pdfId && ids.has(o.pdfId.toLowerCase()))
}

/** Is there an order with this file id (lower case)? */
export async function hasOrderOfPdf(pdfLower: string): Promise<boolean> {
  const ix = await ordersIndexReady()
  if (ix) return ix.hasPdf(pdfLower)
  return (await allOrders()).some((o) => o.pdfId?.toLowerCase() === pdfLower)
}

/**
 * The ids of the orders already stored, as something to ask and to add to: with the index nothing is copied (the ids that this run adds are kept aside), without it a Set of the
 * whole list. For a crawl that asks once per row.
 */
export async function knownOrderIds(): Promise<{ has(id: string): boolean; add(id: string): unknown }> {
  const ix = await ordersIndexReady()
  if (!ix) return new Set((await allOrders()).map((o) => o.id))
  const added = new Set<string>()
  return { has: (id) => added.has(id) || ix.hasOrder(id), add: (id) => added.add(id) }
}

/** The orders of these cases (exact case numbers). */
export async function ordersOfCases(cases: ReadonlySet<string>): Promise<StoredOrder[]> {
  const ix = await ordersIndexReady()
  if (ix) return ix.byCases(cases)
  return (await allOrders()).filter((o) => cases.has(o.caseNumber))
}

/** All stored orders (the last copy of each id). */
export async function allOrders(): Promise<StoredOrder[]> {
  const nix = await ordersIndexReady()
  if (nix) return materialize(nix)
  scheduleMetaBackup({ ifStale: true }) // a first read after a start also takes the first copy of what is already there
  const dir = dataDir()
  const shards = path.join(dir, 'shards')
  const purgedAll = await readPurged()
  const purged = await activePurged()
  const purgeSig = `${purged.size}:${purgedAll.size}`
  const now = Date.now()
  const ep = epoch
  const fresh = !!allMemo && allMemo.dir === dir && now - allMemo.checkedAt < REVALIDATE_MS
  if (fresh && allMemo!.epoch === ep && allMemo!.purgeSig === purgeSig) return allMemo!.orders
  let names: string[]
  if (fresh) {
    names = [...touched] // only what the app itself appended to since
    touched.clear()
  } else {
    try {
      names = (await fs.readdir(shards)).filter((n) => n.endsWith('.jsonl')).sort()
    } catch {
      shardMemo.clear()
      touched.clear()
      allMemo = { dir, purgeSig, checkedAt: now, epoch: ep, orders: [] }
      return []
    }
    for (const k of [...shardMemo.keys()]) if (!names.includes(k)) shardMemo.delete(k)
    touched.clear()
  }
  for (const n of names) {
    if (!(await readShard(shards, n))) shardMemo.delete(n)
  }
  const byId = new Map<string, StoredOrder>()
  for (const n of [...shardMemo.keys()].sort()) for (const o of shardMemo.get(n)!.rows) byId.set(o.id, o)
  const orders = purged.size ? [...byId.values()].filter((o) => !o.pdfId || !purged.has(o.pdfId.toLowerCase())) : [...byId.values()]
  allMemo = { dir, purgeSig, checkedAt: fresh ? allMemo!.checkedAt : now, epoch: ep, orders }
  return orders
}

const byPdf = new WeakMap<StoredOrder[], Map<string, StoredOrder>>()
/** The order whose PDF has this id (a lookup table built once per version of the list: a download job asks for every order, and a scan each time was O(n²)). */
export async function orderByPdfId(pdfId: string): Promise<StoredOrder | undefined> {
  const nix = await ordersIndexReady()
  if (nix) return nix.byPdf(pdfId.toLowerCase())
  const orders = await allOrders()
  let m = byPdf.get(orders)
  if (!m) {
    m = new Map()
    for (const o of orders) if (o.pdfId) m.set(o.pdfId.toLowerCase(), o)
    byPdf.set(orders, m)
  }
  return m.get(pdfId.toLowerCase())
}

// ---- the cache as a whole (Settings › Qarorlar) ---------------------------------------------------

export async function cacheStats(): Promise<OrdersCacheStats> {
  const checked = await loadChecked()
  let withOrders = 0
  let failed = 0
  let last = 0
  for (const c of checked.values()) {
    if (c.seen.length) withOrders++
    if (c.error) failed++
    const t = Date.parse(c.at)
    if (t > last) last = t
  }
  let orders = 0
  let bytes = 0
  const size = async (f: string) => {
    try {
      bytes += (await fs.stat(f)).size
    } catch { /* absent */ }
  }
  await size(checkedFile())
  try {
    const nix = await ordersIndexReady() // the index already knows how many distinct orders the shards hold: no need to read all of them again for a number
    for (const name of await fs.readdir(path.join(dataDir(), 'shards'))) {
      const f = path.join(dataDir(), 'shards', name)
      await size(f)
      if (nix) continue
      // rows are appended, so a re-fetched order can repeat: count distinct ids
      const ids = new Set<string>()
      for (const line of (await fs.readFile(f, 'utf8')).split('\n')) {
        const m = line.match(/"id":"([^"]+)"/)
        if (m) ids.add(m[1])
      }
      orders += ids.size
    }
    if (nix) orders = nix.stats().orders
  } catch { /* no shards yet */ }
  scheduleMetaBackup({ ifStale: true })
  const bk = currentBackup()
  return {
    dir: dataDir(),
    cases: checked.size,
    withOrders,
    orders,
    failed,
    bytes,
    lastCheckedAt: last ? new Date(last).toISOString() : null,
    backup: bk ? { dir: bk.dir, lastAt: bk.lastAt ? new Date(bk.lastAt).toISOString() : null, files: bk.files, days: bk.days } : null,
    restored: lastRestore.files ? { files: lastRestore.files, at: new Date(lastRestore.at).toISOString() } : null,
  }
}
