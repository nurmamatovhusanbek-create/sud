import { inspectEnvelope, parseMultipartFile } from '@/core/public-orders'
import { CaptchaRefusedError } from './order-file'

/**
 * One order's PDF, the cheap way (pure: disk, network and clock are injected, so it is tested without any of them).
 *
 *  1. On disk already → served at once. A published order never changes, so each file costs ONE captcha, ever.
 *  2. Otherwise it is fetched through a single queue: one captcha session at a time with a gap between them (a burst of
 *     clicks must not look like a bot to the captcha, nor burn the VLM key's free quota), and a second request for the
 *     same order joins the one already running instead of spending another token.
 *  3. Only a real PDF is stored (an error page or a half answer never lands on disk).
 */

/**
 * What the bytes ARE, from their first bytes (the site answered something that is not a PDF: which thing it is decides what the person should do).
 * `document` = a real file of another type (Word, an image, an archive: the order exists, it is just not a PDF); `page` = an error page / JSON (a refusal, not an order).
 */
export interface Sniffed {
  kind: 'docx' | 'doc' | 'rtf' | 'image' | 'zip' | 'html' | 'json' | 'empty' | 'text' | 'multipart' | 'unknown'
  document: boolean
  /** words for the person, Uzbek */
  label: string
  /** the first printable characters (an error page says what it is) */
  preview: string
  /** the site's own answer says the FILE IS NOT IN ITS STORAGE (`StorageFileNotFoundException`): asking again can never help */
  missing: boolean
}

export function sniffBytes(b: Uint8Array): Sniffed {
  const buf = Buffer.from(b.subarray(0, 4096))
  const head = buf.toString('latin1')
  const preview = buf.subarray(0, 160).toString('utf8').replace(/[^\p{L}\p{N}\p{P}\p{S} ]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100)
  const mk = (kind: Sniffed['kind'], document: boolean, label: string, missing = false): Sniffed => ({ kind, document, label, preview, missing })
  if (!b.length) return mk('empty', false, 'boʻsh javob')
  if (head.startsWith('PK\x03\x04')) return head.includes('word/') ? mk('docx', true, 'Word hujjati (.docx)') : mk('zip', true, 'arxiv (.zip)')
  if (head.startsWith('\xd0\xcf\x11\xe0')) return mk('doc', true, 'Word hujjati (.doc)')
  if (head.startsWith('{\\rtf')) return mk('rtf', true, 'RTF hujjati')
  if (head.startsWith('\x89PNG') || head.startsWith('\xff\xd8\xff') || head.startsWith('GIF8')) return mk('image', true, 'rasm')
  // the site's multipart envelope that could NOT be opened (cut off on the way, or an unexpected shape): the order may well exist, so this is never «the site has no file»
  const env = inspectEnvelope(b)
  if (env) {
    if (env.declared !== null && env.start + env.declared > b.length) return mk('multipart', false, `yarim kelgan javob (eʼlon qilingan ${env.declared} bayt, kelgani ${Math.max(0, b.length - env.start)})`)
    // an envelope that could not be opened: say what it looked like, so the next report is enough to fix it (no guessing from «124823 bayt»)
    const all = Buffer.from(b)
    const closing = all.indexOf(`--${env.boundary}`, env.start)
    const pdfAt = all.indexOf('%PDF-', env.start)
    const tail = all.subarray(Math.max(0, all.length - 40)).toString('latin1').replace(/[^\x20-\x7e]/g, '.')
    return mk('multipart', false, `oʻqib boʻlmagan konvert (multipart): Content-Length ${env.declared ?? 'yoʻq'}, yopuvchi chegara ${closing >= 0 ? 'bor' : 'yoʻq'}, %PDF- ${pdfAt >= 0 ? `${pdfAt - env.start} bayt keyin` : 'topilmadi'}, oxiri «${tail}»`)
  }
  if (/^\s*<(!doctype|html|\?xml|head|body)/i.test(head)) return mk('html', false, 'veb-sahifa (HTML)')
  if (/^\s*[{[]/.test(head)) return /StorageFileNotFound/i.test(head) ? mk('json', false, 'JSON javob: fayl saytning omborida yoʻq', true) : mk('json', false, 'JSON javob')
  if (/^[\x09\x0a\x0d\x20-\x7e]+$/.test(head) || preview.length > 20) return mk('text', false, 'matn')
  return mk('unknown', false, 'nomaʼlum fayl')
}

export class NotPdfError extends Error {
  readonly what: Sniffed
  readonly size: number
  constructor(bytes: Uint8Array = new Uint8Array()) {
    const what = sniffBytes(bytes)
    super(`Fayl PDF emas: ${what.label}, ${bytes.length} bayt${what.preview && !what.document ? ` («${what.preview}»)` : ''}`)
    this.name = 'NotPdfError'
    this.what = what
    this.size = bytes.length
  }
}

/**
 * public.sud.uz refused every captcha token we could mint, so this order has to be downloaded by the person (in their own
 * browser) and handed to `/api/public-orders/import`. Thrown at once, without spending more captchas, while the refusal
 * is fresh (see `autoPauseMs`).
 */
export class ManualDownloadRequired extends Error {
  constructor(detail = '') {
    super(`public.sud.uz endi qarorni faqat odam tasdiqlagandan keyin beradi${detail ? ` (${detail})` : ''}`)
    this.name = 'ManualDownloadRequired'
  }
}

export interface OrderPdfDeps {
  read: (id: string) => Promise<Uint8Array | null>
  write: (id: string, bytes: Uint8Array, meta?: { name?: string | null; via?: 'download' | 'import' }) => Promise<void>
  /** the raw (multipart-wrapped) file from public.sud.uz, captcha included */
  fetch: (id: string) => Promise<Uint8Array>
  /** an answer kept from an earlier download that could not be opened (see `pdf-store` › unreadable): tried again before any new download, so a better parser costs no captcha */
  readRaw?: (id: string) => Promise<Uint8Array | null>
  keepRaw?: (id: string, raw: Uint8Array) => Promise<void>
  dropRaw?: (id: string) => Promise<void>
  sleep: (ms: number) => Promise<void>
  now: () => number
  /** how many downloads may run at once (read for each new one, so a change of the setting applies at once); absent = one */
  lanes?: () => number
}

export interface OrderPdf {
  /** false = the PDF reached the person but could NOT be kept on disk (`saveError` says why): the page must not count it as downloaded */
  saved: boolean
  saveError?: string
  bytes: Uint8Array
  /** the upstream's own file name (only on a fresh download) */
  filename: string | null
  cached: boolean
}

const isPdf = (b: Uint8Array): boolean => Buffer.from(b.subarray(0, 5)).toString('latin1') === '%PDF-'

/** A file the person downloaded by hand: either the plain PDF or the site's multipart envelope. Anything else is refused. */
export function pdfFromUpload(raw: Uint8Array): { bytes: Uint8Array; filename: string | null } {
  // The site's envelope can hold ANOTHER envelope: some published files were stored as the multipart dump itself (seen in the field: the part's 124 823 bytes start with
  // «--5bus5q… Content-Disposition: form-data; filename="Ижро в…»), so the first unwrapping gave «a file that is not a PDF» which was an envelope. Unwrap until a PDF
  // comes out (at most three layers); the file name is the innermost one the site gave.
  let bytes = raw
  let filename: string | null = null
  for (let depth = 0; depth < 3; depth++) {
    if (depth > 0 && isPdf(bytes)) break
    const part = parseMultipartFile(bytes)
    if (!part) break
    bytes = part.bytes
    if (part.filename && part.filename !== 'order.pdf') filename = part.filename
    if (isPdf(bytes)) break
  }
  if (!isPdf(bytes) && inspectEnvelope(bytes)) {
    // say what the answer looked like: the next report then tells what is wrong instead of «matn, 124823 bayt»
    const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 80))).toString('latin1').replace(/[^\x20-\x7e]/g, '.')
    console.error(`[orders-file] multipart konvert ochilmadi: ${bytes.length} bayt, boshi ${JSON.stringify(Buffer.from(bytes.subarray(0, 260)).toString('latin1').replace(/[^\x20-\x7e\r\n]/g, '.'))}, oxiri ${JSON.stringify(tail)}`)
  }
  if (!isPdf(bytes)) throw new NotPdfError(bytes)
  return { bytes, filename }
}

/** one order's download (captcha, the request, saving) must end within this: a step that never answers must not hold the whole queue (a bulk run looked running for hours and moved nothing) */
export const ORDER_DEADLINE_MS = 4 * 60_000

/** the promise's own answer, or an error after `ms` (real timer: the loader's `sleep` is a fake clock in tests); the promise itself is not cancelled, only no longer waited for */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Yuklash ${Math.round(ms / 60_000)} daqiqada tugamadi: sayt yoki captcha javob bermadi (qaror keyinroq qayta uriniladi)`)), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

export function createOrderPdfLoader(deps: OrderPdfDeps, gapMs = 2000, autoPauseMs = 30 * 60_000, deadlineMs = ORDER_DEADLINE_MS) {
  const inflight = new Map<string, Promise<OrderPdf>>()
  // the downloads waiting for a lane, and how many are running; `lanes` (the person's setting, 1 by default) says how many may run at once
  const waiting: Array<() => void> = []
  let active = 0
  const lanes = (): number => Math.max(1, Math.floor(deps.lanes?.() ?? 1))
  const pump = (): void => {
    while (active < lanes() && waiting.length) {
      active++
      waiting.shift()!()
    }
  }
  const inLane = <T,>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        fn().then(resolve, reject).finally(() => {
          active--
          pump()
        })
      })
      pump()
    })
  let lastStart = 0
  // after a captcha refusal the automatic download is switched off for a while: every further click would burn up to
  // three more captcha sessions on a door that is known to be shut. `retryAuto` (the person's «qayta urinish») reopens it.
  let pausedUntil = 0
  let pausedWhy = ''

  async function download(id: string): Promise<OrderPdf> {
    // another request may have stored it while this one waited in the queue
    const hit = await deps.read(id)
    if (hit) return { bytes: hit, filename: null, cached: true, saved: true }
    if (deps.now() < pausedUntil) throw new ManualDownloadRequired(pausedWhy) // refused while this one waited in the queue
    // starts are spaced `gapMs` apart: the place is RESERVED before waiting, so two lanes never both think it is their turn
    const startAt = Math.max(deps.now(), lastStart ? lastStart + gapMs : 0)
    lastStart = startAt
    const wait = startAt - deps.now()
    if (wait > 0) await deps.sleep(wait)
    // an unreadable answer kept from before: open it with the parser as it is now, no captcha, no request
    const kept = await deps.readRaw?.(id).catch(() => null)
    if (kept) {
      try {
        const k = pdfFromUpload(kept)
        await deps.write(id, k.bytes, { name: k.filename, via: 'download' })
        await deps.dropRaw?.(id)
        return { bytes: k.bytes, filename: k.filename, cached: false, saved: true }
      } catch {
        /* still unreadable: ask the site again below */
      }
    }
    let raw: Uint8Array
    try {
      raw = await deps.fetch(id)
    } catch (e) {
      if (e instanceof CaptchaRefusedError) {
        pausedUntil = deps.now() + autoPauseMs
        pausedWhy = e.message.replace(/^public\.sud\.uz file: /, '')
        throw new ManualDownloadRequired(pausedWhy)
      }
      throw e
    }
    let opened: { bytes: Uint8Array; filename: string | null }
    try {
      opened = pdfFromUpload(raw) // some files may already be plain
    } catch (e) {
      // an envelope we could not open: keep the answer, so a later fix opens it without a new captcha
      if (e instanceof NotPdfError && e.what.kind === 'multipart') await deps.keepRaw?.(id, raw).catch(() => {})
      throw e
    }
    const { bytes, filename } = opened
    await deps.dropRaw?.(id).catch(() => {})
    // a full disk must not lose the file the person just waited for: it is returned either way, but whether it was KEPT is reported
    let saveError: string | undefined
    await deps.write(id, bytes, { name: filename, via: 'download' }).catch((e) => {
      saveError = e instanceof Error ? e.message : String(e)
    })
    return { bytes, filename, cached: false, saved: !saveError, saveError }
  }

  return async function load(id: string, opts: { retryAuto?: boolean } = {}): Promise<OrderPdf> {
    const hit = await deps.read(id)
    if (hit) return { bytes: hit, filename: null, cached: true, saved: true }
    if (opts.retryAuto) pausedUntil = 0
    else if (deps.now() < pausedUntil) throw new ManualDownloadRequired(pausedWhy)
    const running = inflight.get(id)
    if (running) return running
    const job = inLane(() => withDeadline(download(id), deadlineMs)) // one failure never blocks the others
    inflight.set(id, job)
    try {
      return await job
    } finally {
      inflight.delete(id)
    }
  }
}
