import 'server-only'
import fs from 'node:fs/promises'
import path from 'node:path'
import { dataDir } from './data-dir'
import { isOrderFileId } from '@/core/public-orders'
import { scheduleMetaBackup } from './meta-backup-runner'
import { ordersIndex, type FileEntry, type OrdersIndex } from '@/lib/native/orders-index'

/**
 * Downloaded order PDFs, one file per order: `<data dir>/files/<pdf id>.pdf` (default `~/.sud-tizimi/public-orders/files`).
 * Like the rest of the orders cache it lives outside the project and the app never deletes it on its own (the person's «Butunlay oʻchirish» in Qarorlar › Tozalangan is the one door, `removePdf`). Only a uuid ever becomes
 * a file name; a file is written whole or not at all (temp file + rename), 0600 in a 0700 folder.
 */

const dir = () => path.join(dataDir(), 'files')
const fileOf = (id: string): string | null => (isOrderFileId(id) ? path.join(dir(), `${id.toLowerCase()}.pdf`) : null)

export async function readPdf(id: string): Promise<Uint8Array | null> {
  const f = fileOf(id)
  if (!f) return null
  try {
    const b = await fs.readFile(f)
    return b.length > 5 && b.subarray(0, 5).toString('latin1') === '%PDF-' ? new Uint8Array(b) : null // a damaged file is fetched again
  } catch {
    return null
  }
}

/** Delete one order's PDF (only «Tozalangan» › «Butunlay oʻchirish» does; nothing else ever removes a file). True when a file was there. */
export async function removePdf(id: string): Promise<boolean> {
  const f = fileOf(id)
  if (!f) return false
  try {
    await fs.unlink(f)
    noteFile(id)
    return true
  } catch {
    return false
  }
}

/**
 * `rename` that survives a moment of interference. On Windows a freshly written file is often held for a split second by an
 * antivirus scan or the indexer, and `rename` then fails with EPERM / EBUSY / EACCES although a retry works. Anything else (a
 * missing folder, a full disk) fails at once. Pure over injected `rename` / `sleep`, so it is tested without a disk.
 */
export async function renameWithRetry(
  from: string,
  to: string,
  io: { rename: (a: string, b: string) => Promise<void>; sleep: (ms: number) => Promise<void> } = { rename: fs.rename, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
  tries = 6,
): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await io.rename(from, to)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code
      if (i >= tries - 1 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e
      await io.sleep(80 * (i + 1)) // 80, 160, 240 … ms
    }
  }
}

// ---- answers that could not be opened ---------------------------------------------------------------------------
// `<data dir>/unreadable/<id>.bin`: the RAW answer of the site when it was an envelope the app could not open (each download costs a captcha). Kept (at most 6 MB, 0600) so a
// parser that learns the shape later opens it WITHOUT downloading again; removed once the order is saved. Never listed as an order file: it is not in `files/`.
const rawDir = () => path.join(dataDir(), 'unreadable')
const RAW_MAX = 6 * 1024 * 1024
export async function keepRaw(id: string, bytes: Uint8Array): Promise<void> {
  if (!isOrderFileId(id) || bytes.length > RAW_MAX) return
  await fs.mkdir(rawDir(), { recursive: true, mode: 0o700 })
  await fs.writeFile(path.join(rawDir(), `${id.toLowerCase()}.bin`), bytes, { mode: 0o600 })
}
export async function readRaw(id: string): Promise<Uint8Array | null> {
  if (!isOrderFileId(id)) return null
  try {
    return new Uint8Array(await fs.readFile(path.join(rawDir(), `${id.toLowerCase()}.bin`)))
  } catch {
    return null
  }
}
export async function dropRaw(id: string): Promise<void> {
  if (isOrderFileId(id)) await fs.rm(path.join(rawDir(), `${id.toLowerCase()}.bin`), { force: true }).catch(() => {})
}

export async function writePdf(id: string, bytes: Uint8Array, meta: { name?: string | null; via?: 'download' | 'import' } = {}): Promise<void> {
  const f = fileOf(id)
  if (!f) throw new Error('bad id')
  await fs.mkdir(dir(), { recursive: true, mode: 0o700 })
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, bytes, { mode: 0o600 })
  try {
    await renameWithRetry(tmp, f)
  } catch (e) {
    // last resort: copy over (works where a rename is refused), then drop the temp file; if even that fails, say why
    try {
      await fs.copyFile(tmp, f)
    } catch {
      await fs.rm(tmp, { force: true }).catch(() => {})
      throw e
    }
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
  // trust, but verify: the file the page will count as «Yuklangan» must really be there, whole
  const st = await fs.stat(f).catch(() => null)
  if (!st || st.size !== bytes.length) throw new Error('fayl diskka toʻliq yozilmadi')
  noteFile(id)
  // remember that it was saved: if the file is deleted later, the Qarorlar page still knows it was here (and when, how big)
  await appendDownload({ pdfId: id.toLowerCase(), size: bytes.length, savedAt: Date.now(), name: meta.name ?? '', via: meta.via ?? 'download' }).catch(() => {})
}

// ---- the download log ---------------------------------------------------------------------------------------------
// `<data dir>/downloads.jsonl`: one line each time a PDF is stored (append-only, newest line per pdf id wins, never deleted by
// the app, like the rest of the orders cache). It is what tells «yuklangan» (file there) from «mavjud emas» (was saved, file
// gone): the file's presence alone cannot say whether it ever existed. A re-download appends a fresh line.

export interface DownloadRecord {
  pdfId: string
  size: number
  savedAt: number
  /** the court's own file name, when known */
  name: string
  /** `seen`: the file was already on disk when the log started (or was added by hand); the time is its modification time */
  via: 'download' | 'import' | 'seen'
}

const logFile = () => path.join(dataDir(), 'downloads.jsonl')
let chain: Promise<unknown> = Promise.resolve()
const serial = <T,>(job: () => Promise<T>): Promise<T> => {
  const run = chain.then(job, job)
  chain = run.catch(() => undefined)
  return run
}

function appendDownload(r: DownloadRecord): Promise<void> {
  return serial(async () => {
    await fs.mkdir(dir(), { recursive: true, mode: 0o700 })
    await fs.appendFile(logFile(), JSON.stringify(r) + '\n', { encoding: 'utf8', mode: 0o600 })
    scheduleMetaBackup()
  })
}

let logMemo: { file: string; sig: string; map: Map<string, DownloadRecord> } | null = null

/** the log, parsed once per version of the file (its size and time say when it changed); the map is shared: `readDownloads` hands out a copy */
async function loadDownloads(): Promise<Map<string, DownloadRecord>> {
  const f = logFile()
  const st = await fs.stat(f).catch(() => null)
  if (!st) return new Map() // nothing downloaded yet
  const sig = `${st.size}:${st.mtimeMs}`
  if (logMemo?.file === f && logMemo.sig === sig) return logMemo.map
  const m = new Map<string, DownloadRecord>()
  let text = ''
  try {
    text = await fs.readFile(f, 'utf8')
  } catch {
    return m
  }
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const r = JSON.parse(line) as Partial<DownloadRecord>
      if (r && typeof r.pdfId === 'string' && isOrderFileId(r.pdfId) && typeof r.size === 'number' && typeof r.savedAt === 'number') {
        m.set(r.pdfId.toLowerCase(), { pdfId: r.pdfId.toLowerCase(), size: r.size, savedAt: r.savedAt, name: typeof r.name === 'string' ? r.name : '', via: r.via === 'import' || r.via === 'seen' ? r.via : 'download' })
      }
    } catch { /* a torn last line */ }
  }
  logMemo = { file: f, sig, map: m }
  return m
}

/** several log lines in one write */
function appendDownloads(rs: DownloadRecord[]): Promise<void> {
  return serial(async () => {
    await fs.mkdir(dir(), { recursive: true, mode: 0o700 })
    await fs.appendFile(logFile(), rs.map((r) => JSON.stringify(r)).join('\n') + '\n', { encoding: 'utf8', mode: 0o600 })
    scheduleMetaBackup()
  })
}

export async function readDownloads(): Promise<Map<string, DownloadRecord>> {
  const ix = ordersIndex()
  if (ix) {
    await syncLogNative(ix)
    const m = new Map<string, DownloadRecord>()
    for (const page of ix.history()) for (const r of page) m.set(r.pdfId, { pdfId: r.pdfId, size: r.size, savedAt: r.savedAt, name: r.name, via: r.via })
    return m
  }
  return new Map(await loadDownloads())
}

/**
 * The history for the page: the log, plus a `seen` line for every PDF on disk the log does not know yet (files saved before
 * the log existed, or dropped into the folder by hand), so deleting THOSE later is recognised too.
 */
export async function syncDownloads(onDisk: Map<string, { size: number; savedAt: number }>): Promise<Map<string, DownloadRecord>> {
  const history = await readDownloads()
  const unseen: DownloadRecord[] = []
  for (const [id, f] of onDisk) {
    if (history.has(id)) continue
    const rec: DownloadRecord = { pdfId: id, size: f.size, savedAt: f.savedAt, name: '', via: 'seen' }
    history.set(id, rec)
    unseen.push(rec)
  }
  if (unseen.length) {
    await appendDownloads(unseen).catch(() => {}) // one write for all of them (it used to be one write each)
    ordersIndex()?.historyIngest(new TextEncoder().encode(unseen.map((r) => JSON.stringify(r)).join('\n') + '\n')) // the index knows them at once
  }
  return history
}

type PdfInfo = { size: number; savedAt: number }
/**
 * What `listPdfs()` last found. The Qarorlar page asks for the list on every page turn, every search and after every downloaded order, and it used to `stat` EVERY
 * PDF each time (thousands of files, milliseconds each on Windows with an antivirus: the page slowed with every order saved). Now one `stat` of the FOLDER says whether
 * anything was added or removed since (its modification time moves; a time that is only just old enough is not trusted, as file systems stamp coarsely): if not, the
 * last list is returned as it is. If it did, the folder is read once and only the NEW names (and the files the app itself rewrote, `listTouched`) are stat'ed.
 */
let listMemo: { dir: string; dirMtime: number; takenAt: number; epoch: number; map: Map<string, PdfInfo> } | null = null
let listEpoch = 0
const listTouched = new Set<string>()
/** a folder time this close to the moment we looked is ambiguous (a change in the same clock tick would not move it): read the folder again */
const RACY_MS = 2_000

/** the app wrote or deleted this order's PDF */
function noteFile(id: string): void {
  listTouched.add(id.toLowerCase())
  listEpoch++
}

/** Test hook: forget what was listed. */
export function resetPdfList(): void {
  listMemo = null
  listTouched.clear()
  const ix = ordersIndex()
  if (ix) {
    delete ix.slot.files
    delete ix.slot.log
    ix.filesDiff([], []) // the file table starts again from the folder
    ix.historyClear()
  }
}

async function statPdf(id: string): Promise<PdfInfo | null> {
  try {
    const st = await fs.stat(path.join(dir(), `${id}.pdf`))
    return st.size > 5 ? { size: st.size, savedAt: st.mtimeMs } : null
  } catch {
    return null // gone
  }
}

// ---- the Rust index (native/orders) holds the file table and the download log's view: the same decisions as `listPdfs` / `loadDownloads`, with no JS map of the archive ----------

let syncChain: Promise<unknown> = Promise.resolve()
/** one sync at a time (two folder reads at once would only do the work twice, and a late one must not undo an early one) */
function serialSync<T>(job: () => Promise<T>): Promise<T> {
  const run = syncChain.then(job, job)
  syncChain = run.catch(() => undefined)
  return run
}

/** `cheap`: the last update looked only at the files the app itself wrote (no folder read); `fullAt`: when the folder was last read whole */
interface FilesSync { dir: string; dirMtime: number; takenAt: number; epoch: number; cheap: boolean; fullAt: number }
const REVALIDATE_MS = 60_000
interface LogSync { file: string; offset: number; size: number; mtime: number; tail: Uint8Array }
interface MapCopy { rev: number; map: Map<string, PdfInfo>; timer: ReturnType<typeof setTimeout> | null }
const STAT_AT_ONCE = 128

/** the file table follows the folder: the folder's own time says whether anything changed; if so it is read once and only the NEW names (and the ones the app rewrote) are stat'ed */
export function syncFilesIndex(ix: OrdersIndex): Promise<void> {
  return serialSync(async () => {
    const d = dir()
    const takenAt = Date.now()
    const dst = await fs.stat(d).catch(() => null)
    let nfiles = (ix.slot.files as FilesSync | undefined) ?? null
    if (nfiles && nfiles.dir !== d) {
      ix.filesDiff([], []) // another folder: what was known of the old one goes
      nfiles = null
      delete ix.slot.files
    }
    if (!dst) {
      if (nfiles) ix.filesDiff([], [])
      delete ix.slot.files
      return
    }
    // nothing changed since: the folder's time is what it was (a time that is only just old is not trusted, unless the app's own writes explain it) and the app wrote nothing
    if (nfiles && nfiles.epoch === listEpoch && nfiles.dirMtime === dst.mtimeMs && (nfiles.cheap || nfiles.takenAt - dst.mtimeMs > RACY_MS) && !(nfiles.cheap && takenAt - nfiles.fullAt >= REVALIDATE_MS)) return
    const ep = listEpoch
    // the folder's time moved because the APP wrote or deleted files (it says which: `listTouched`) and the folder was read whole less than a minute ago: look at those files only.
    // (At 200 000 files a read of the whole folder after every saved order is what made the page slower with every download.) A change by hand shows at the next whole read.
    if (nfiles && nfiles.epoch !== ep && takenAt - nfiles.fullAt < REVALIDATE_MS && listTouched.size > 0) {
      const ids = [...listTouched]
      listTouched.clear()
      const found: FileEntry[] = []
      const lost: string[] = []
      for (let i = 0; i < ids.length; i += STAT_AT_ONCE) {
        await Promise.all(
          ids.slice(i, i + STAT_AT_ONCE).map(async (key) => {
            const info = await statPdf(key)
            if (info) found.push({ id: key, size: info.size, savedAt: info.savedAt })
            else lost.push(key)
          }),
        )
      }
      ix.filesSet(found)
      ix.filesDel(lost)
      ix.slot.files = { dir: d, dirMtime: dst.mtimeMs, takenAt, epoch: ep, cheap: true, fullAt: nfiles.fullAt } satisfies FilesSync
      return
    }
    const names = await fs.readdir(d)
    const redo = [...listTouched] // the app rewrote these: look at them again
    listTouched.clear()
    const asWritten = new Map<string, string>() // lower case → the name as it is on disk
    for (const n of names) {
      if (!n.endsWith('.pdf')) continue
      const id = n.slice(0, -4)
      if (isOrderFileId(id)) asWritten.set(id.toLowerCase(), id) // temp files and strangers are not orders
    }
    const need = ix.filesDiff([...asWritten.keys()], redo)
    const found: FileEntry[] = []
    const lost: string[] = []
    for (let i = 0; i < need.length; i += STAT_AT_ONCE) {
      await Promise.all(
        need.slice(i, i + STAT_AT_ONCE).map(async (key) => {
          const info = await statPdf(asWritten.get(key) ?? key)
          if (info) found.push({ id: key, size: info.size, savedAt: info.savedAt })
          else lost.push(key)
        }),
      )
    }
    ix.filesSet(found)
    ix.filesDel(lost)
    ix.slot.files = { dir: d, dirMtime: dst.mtimeMs, takenAt, epoch: ep, cheap: false, fullAt: takenAt } satisfies FilesSync
  })
}

const TAIL = 64

/**
 * The download log (`downloads.jsonl`) is append-only, so the index reads only what was added since last time. Before trusting the old offset the bytes just before it are compared
 * with what was seen there (a log replaced or rewritten by hand shows as a difference): then the whole file is read again.
 */
export function syncLogNative(ix: OrdersIndex): Promise<void> {
  return serialSync(async () => {
    const f = logFile()
    const st = await fs.stat(f).catch(() => null)
    const nlog = (ix.slot.log as LogSync | undefined) ?? null
    const same = !!nlog && nlog.file === f
    if (!st) {
      if (nlog && nlog.offset > 0) ix.historyClear()
      ix.slot.log = { file: f, offset: 0, size: -1, mtime: 0, tail: new Uint8Array(0) } satisfies LogSync
      return
    }
    if (nlog && same && st.size === nlog.size && st.mtimeMs === nlog.mtime) return // nothing happened to the file
    let from = 0
    let before: Uint8Array = Buffer.alloc(0)
    const fh = await fs.open(f, 'r')
    try {
      if (nlog && same && st.size >= nlog.offset && nlog.offset > 0) {
        const t = nlog.tail
        const check = Buffer.alloc(t.length)
        if (t.length) await fh.read(check, 0, t.length, nlog.offset - t.length)
        if (check.equals(t) && !(st.size === nlog.size && st.mtimeMs !== nlog.mtime)) {
          from = nlog.offset
          before = t
        }
      }
      const bytes = Buffer.alloc(Math.max(0, st.size - from))
      for (let got = 0; got < bytes.length; ) {
        const { bytesRead } = await fh.read(bytes, got, bytes.length - got, from + got)
        if (!bytesRead) break
        got += bytesRead
      }
      if (from === 0) ix.historyClear()
      ix.historyIngest(bytes)
      const nl = bytes.lastIndexOf(10)
      const used = nl >= 0 ? nl + 1 : 0 // only whole lines move the offset: a half-written last line is read again next time
      const seen = Buffer.concat([before, bytes.subarray(0, used)])
      ix.slot.log = { file: f, offset: from + used, size: st.size, mtime: st.mtimeMs, tail: seen.subarray(Math.max(0, seen.length - TAIL)) } satisfies LogSync
    } finally {
      await fh.close()
    }
  })
}

/** the log is read; files on disk it does not know get a `seen` line (as `syncDownloads` does) so deleting them later is recognised */
export async function syncHistoryIndex(ix: OrdersIndex): Promise<void> {
  await syncLogNative(ix)
  const unseen = ix.filesUnseen()
  if (!unseen.length) return
  const recs: DownloadRecord[] = unseen.map((f) => ({ pdfId: f.id, size: f.size, savedAt: f.savedAt, name: '', via: 'seen' }))
  await appendDownloads(recs).catch(() => {})
  ix.historyIngest(new TextEncoder().encode(recs.map((r) => JSON.stringify(r)).join('\n') + '\n'))
}

/** How many PDFs are on disk and how many bytes: from the index when it is there (no list of the archive is built for a number), else from the list. */
export async function pdfTotals(): Promise<{ count: number; bytes: number }> {
  const ix = ordersIndex()
  if (ix) {
    await syncFilesIndex(ix)
    const st = ix.stats()
    return { count: st.files, bytes: st.file_bytes }
  }
  const all = await listPdfs()
  let bytes = 0
  for (const v of all.values()) bytes += v.size
  return { count: all.size, bytes }
}

/** Every PDF on disk: order id → size and when it was saved (the Qarorlar search shows «Yuklangan» from this). The map is shared: read it, never change it. */
export async function listPdfs(): Promise<Map<string, PdfInfo>> {
  const nix = ordersIndex()
  if (nix) {
    await syncFilesIndex(nix)
    let a = nix.slot.fileMap as MapCopy | undefined
    if (!a || a.rev !== nix.rev) {
      if (a?.timer) clearTimeout(a.timer)
      const map = new Map<string, PdfInfo>()
      for (const page of nix.files()) for (const e of page) map.set(e.id, { size: e.size, savedAt: e.savedAt })
      a = { rev: nix.rev, map, timer: null }
      nix.slot.fileMap = a
    }
    // built when asked and dropped a little after the last ask: the heap holds the archive's file list only while somebody uses it
    const mine = a
    if (mine.timer) clearTimeout(mine.timer)
    mine.timer = setTimeout(() => {
      if (nix.slot.fileMap === mine) delete nix.slot.fileMap
    }, 30_000)
    mine.timer.unref?.()
    return mine.map
  }
  const d = dir()
  const takenAt = Date.now()
  const dst = await fs.stat(d).catch(() => null)
  if (!dst) {
    listMemo = null
    return new Map() // nothing downloaded yet
  }
  const m = listMemo && listMemo.dir === d ? listMemo : null
  if (m && m.epoch === listEpoch && m.dirMtime === dst.mtimeMs && m.takenAt - dst.mtimeMs > RACY_MS) return m.map
  const ep = listEpoch
  const names = await fs.readdir(d)
  const redo = new Set(listTouched) // the app rewrote these: look at them again
  listTouched.clear()
  const out = new Map<string, PdfInfo>()
  await Promise.all(
    names.map(async (n) => {
      const id = n.slice(0, -4)
      if (!n.endsWith('.pdf') || !isOrderFileId(id)) return // temp files and strangers are not orders
      const key = id.toLowerCase()
      const old = m?.map.get(key)
      if (old && !redo.has(key)) {
        out.set(key, old) // already looked at
        return
      }
      const info = await statPdf(id)
      if (info) out.set(key, info)
    }),
  )
  listMemo = { dir: d, dirMtime: dst.mtimeMs, takenAt, epoch: ep, map: out }
  return out
}
