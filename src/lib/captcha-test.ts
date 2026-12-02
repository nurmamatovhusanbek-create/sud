import 'server-only'
import zlib from 'node:zlib'
import { getDb } from './db'
import { ocrPredict } from './captcha-ocr'

/**
 * Tests of the local captcha reader on THIS computer's own picture base (`captcha_solved`: every picture the site accepted an answer for, with the answer and the expression).
 * Everything is local: the reader (a model file in this repository) reads stored pictures; no site is asked and no model is called.
 */

export interface ReaderTest {
  /** pictures in the base, and how many were read now (the newest first) */
  stored: number
  tested: number
  /** the reader's answer equalled the stored (site-accepted) answer */
  correct: number
  /** the reader read an expression that is not «number sign number» (it would send nothing) */
  unreadable: number
  accuracyPercent: number
  /** the first misses: what the picture said, what the reader read */
  misses: Array<{ expr: string; read: string; answer: number; readAnswer: number | null }>
  ms: number
  /** why it could not run, when it could not */
  problem?: string
}

const tick = () => new Promise<void>((r) => setImmediate(r))

export async function testReader(limit = 300): Promise<ReaderTest> {
  const t0 = Date.now()
  const db = getDb()
  const stored = Number((db.prepare('SELECT COUNT(*) AS n FROM captcha_solved').get() as { n: number }).n)
  const rows = db.prepare('SELECT answer, expr, png FROM captcha_solved ORDER BY solved_at DESC LIMIT ?').all(Math.max(1, Math.min(2000, Math.floor(limit)))) as Array<{ answer: number; expr: string | null; png: Uint8Array }>
  const out: ReaderTest = { stored, tested: 0, correct: 0, unreadable: 0, accuracyPercent: 0, misses: [], ms: 0 }
  for (const r of rows) {
    const read = await ocrPredict(Buffer.from(r.png).toString('base64'))
    out.tested++
    if (!read) {
      out.unreadable++
      if (out.misses.length < 12) out.misses.push({ expr: r.expr ?? String(r.answer), read: '—', answer: Number(r.answer), readAnswer: null })
    } else if (read.answer === Number(r.answer)) {
      out.correct++
    } else if (out.misses.length < 12) {
      out.misses.push({ expr: r.expr ?? String(r.answer), read: read.expr, answer: Number(r.answer), readAnswer: read.answer })
    }
    if (out.tested % 25 === 0) await tick() // the server keeps answering while thousands of pictures are read
  }
  out.accuracyPercent = out.tested ? Math.round((out.correct / out.tested) * 100) : 0
  out.ms = Date.now() - t0
  return out
}

/**
 * The picture base as ONE file the operator can keep or hand over: gzip of lines of JSON `{ sha, site, answer, expr, solvedAt, png }` (`png` = base64). The pictures are the captcha's
 * own (a random font, colours and noise around a small sum): nothing about a person or a company is in them. Read from SQL in pages, never all at once.
 */
export function exportPictures(pageRows = 200): ReadableStream<Uint8Array> {
  const gz = zlib.createGzip()
  void (async () => {
    try {
      const db = getDb()
      for (let offset = 0; ; offset += pageRows) {
        const rows = db.prepare('SELECT sha, site, answer, expr, solved_at, png FROM captcha_solved ORDER BY solved_at ASC LIMIT ? OFFSET ?').all(pageRows, offset) as Array<{ sha: string; site: string; answer: number; expr: string | null; solved_at: number; png: Uint8Array }>
        if (!rows.length) break
        const text = rows.map((r) => JSON.stringify({ sha: r.sha, site: r.site, answer: Number(r.answer), expr: r.expr, solvedAt: Number(r.solved_at), png: Buffer.from(r.png).toString('base64') })).join('\n') + '\n'
        gz.write(text)
        await tick()
      }
    } catch {
      /* a failed read ends the file where it is */
    }
    gz.end()
  })()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      gz.on('data', (c: Buffer) => controller.enqueue(new Uint8Array(c)))
      gz.on('end', () => controller.close())
      gz.on('error', (e) => controller.error(e))
    },
    cancel() {
      gz.destroy()
    },
  })
}
