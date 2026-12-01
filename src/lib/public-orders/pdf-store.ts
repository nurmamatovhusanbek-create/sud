import 'server-only'
import fs from 'node:fs/promises'
import path from 'node:path'
import { dataDir } from './data-dir'
import { isOrderFileId } from '@/core/public-orders'
import { scheduleMetaBackup } from './meta-backup-runner'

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
  if (unseen.length) await appendDownloads(unseen).catch(() => {}) // one write for all of them (it used to be one write each)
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
}

async function statPdf(id: string): Promise<PdfInfo | null> {
  try {
    const st = await fs.stat(path.join(dir(), `${id}.pdf`))
    return st.size > 5 ? { size: st.size, savedAt: st.mtimeMs } : null
  } catch {
    return null // gone
  }
}

/** Every PDF on disk: order id → size and when it was saved (the Qarorlar search shows «Yuklangan» from this). The map is shared: read it, never change it. */
export async function listPdfs(): Promise<Map<string, PdfInfo>> {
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
