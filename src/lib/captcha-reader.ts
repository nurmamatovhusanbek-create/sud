import 'server-only'
import { getDb } from './db'
import { decodePng } from './captcha-png'
import { addToLibrary, emptyLibrary, labelled, readPicture, VEC_LEN, type Library, type LocalReading } from '@/core/captcha-reader'

/**
 * The local captcha reader's SERVER side: the labelled characters in SQLite, the in-memory example set, and the GATE that decides whether the reader may answer.
 *
 *  1. LEARNING. Every picture the site accepted an answer for (with the expression a model, or this reader, read) is cut into characters; when the number of
 *     pieces equals the number of characters in the expression, each piece is stored with its character. Nothing the site refused is ever learned.
 *  2. SHADOW. While the reader has not proven itself it only WATCHES: for each picture it reads, a model reads it too, and once the site has accepted the model's
 *     answer the two are compared. A reading the reader was SURE about (every character trusted) is counted right or wrong.
 *  3. LIVE. When there are enough examples and the last confident readings were right at least 98 % of the time, the reader answers on its own, for confident
 *     readings only; everything else still goes to the model. If its live answers start to be refused (under 90 % of the last 20 or more) it drops back to
 *     SHADOW and has to qualify again. So a bad reader costs a few refused attempts, never a lasting problem.
 */

export const MIN_PICTURES = 150 // pictures learned from, before the reader may go live
export const MIN_SHADOW = 60 // confident shadow readings before the reader may go live
export const SHADOW_ACCURACY = 0.98
export const LIVE_FLOOR = 0.9
export const LIVE_MIN = 20
const SHADOW_WINDOW = 200
const LIVE_WINDOW = 50
export const MAX_GLYPHS = 30_000

let cache: Library | null = null
const META = 'captcha_reader'

interface State {
  shadow: number[] // 1 = a confident reading was right, 0 = wrong; the last SHADOW_WINDOW
  live: number[] // the same for live answers
  liveOn: boolean
}

function readState(): State {
  try {
    const r = getDb().prepare('SELECT v FROM meta WHERE k = ?').get(META) as { v: string } | undefined
    const j = r ? (JSON.parse(String(r.v)) as Partial<State>) : {}
    return { shadow: Array.isArray(j.shadow) ? j.shadow : [], live: Array.isArray(j.live) ? j.live : [], liveOn: !!j.liveOn }
  } catch {
    return { shadow: [], live: [], liveOn: false }
  }
}

function writeState(s: State): void {
  try {
    getDb().prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(META, JSON.stringify(s))
  } catch {
    /* ignore */
  }
}

const rate = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)

/** the example set, loaded once and kept in memory (a few megabytes at the cap) */
function library(): Library {
  if (cache) return cache
  let lib = emptyLibrary()
  try {
    const rows = getDb().prepare('SELECT ch, vec FROM captcha_glyphs ORDER BY id').all() as Array<{ ch: string; vec: Uint8Array }>
    const chs: string[] = []
    const vec = new Uint8Array(rows.length * VEC_LEN)
    rows.forEach((r, i) => {
      const v = Buffer.from(r.vec)
      if (v.length !== VEC_LEN) return
      chs.push(String(r.ch))
      vec.set(v, i * VEC_LEN)
    })
    lib = { ch: chs, vec: vec.subarray(0, chs.length * VEC_LEN) }
  } catch {
    /* an unreadable table is an empty reader */
  }
  cache = lib
  return lib
}

export function resetReaderCacheForTests(): void {
  cache = null
}

/** Learn from a picture the site accepted: store its characters, labelled. Returns how many were stored (0 when the picture did not split as the expression says). */
export function learn(sha: string, pngBase64: string, expr: string | null): number {
  if (!expr) return 0
  try {
    const px = decodePng(Buffer.from(pngBase64, 'base64'))
    if (!px) return 0
    const parts = labelled(px, expr)
    if (!parts) return 0
    const db = getDb()
    if (db.prepare('SELECT 1 AS x FROM captcha_glyphs WHERE sha = ? LIMIT 1').get(sha)) return 0 // this picture already taught it
    const ins = db.prepare('INSERT INTO captcha_glyphs (ch, vec, sha) VALUES (?, ?, ?)')
    let lib = library()
    for (const p of parts) {
      ins.run(p.ch, Buffer.from(p.v), sha)
      lib = addToLibrary(lib, p.ch, p.v)
    }
    cache = lib
    // a bounded set: the oldest examples go first
    const n = Number((db.prepare('SELECT COUNT(*) AS n FROM captcha_glyphs').get() as { n: number }).n)
    if (n > MAX_GLYPHS) {
      db.prepare('DELETE FROM captcha_glyphs WHERE id IN (SELECT id FROM captcha_glyphs ORDER BY id ASC LIMIT ?)').run(n - MAX_GLYPHS)
      cache = null
    }
    return parts.length
  } catch {
    return 0
  }
}

/** The reader's reading of a picture, or null when it cannot read it. */
export function predict(pngBase64: string): LocalReading | null {
  try {
    const lib = library()
    if (lib.ch.length < 30) return null // too few examples to say anything
    const px = decodePng(Buffer.from(pngBase64, 'base64'))
    return px ? readPicture(px, lib) : null
  } catch {
    return null
  }
}

export function pictureCount(): number {
  try {
    return Number((getDb().prepare('SELECT COUNT(DISTINCT sha) AS n FROM captcha_glyphs').get() as { n: number }).n)
  } catch {
    return 0
  }
}

/** may the reader answer on its own now */
export function isLive(): boolean {
  return readState().liveOn
}

/** SHADOW: a confident reading was compared with the answer the site accepted. May switch the reader live. */
export function recordShadow(correct: boolean): void {
  const s = readState()
  s.shadow = [...s.shadow, correct ? 1 : 0].slice(-SHADOW_WINDOW)
  if (!s.liveOn && s.shadow.length >= MIN_SHADOW && rate(s.shadow) >= SHADOW_ACCURACY && pictureCount() >= MIN_PICTURES) {
    s.liveOn = true
    s.live = []
    console.log(`[captcha] local reader is LIVE: ${s.shadow.length} confident readings, ${Math.round(rate(s.shadow) * 100)} % right, ${pictureCount()} pictures learned`)
  }
  writeState(s)
}

/** LIVE: the reader's own answer was accepted (true) or refused (false). Drops back to SHADOW when it is refused too often. */
export function recordLive(accepted: boolean): void {
  const s = readState()
  s.live = [...s.live, accepted ? 1 : 0].slice(-LIVE_WINDOW)
  if (s.liveOn && s.live.length >= LIVE_MIN && rate(s.live) < LIVE_FLOOR) {
    s.liveOn = false
    s.shadow = [] // it must prove itself again
    console.error(`[captcha] local reader dropped back to SHADOW: only ${Math.round(rate(s.live) * 100)} % of its last ${s.live.length} answers were accepted`)
  }
  writeState(s)
}

export interface ReaderStatus {
  mode: 'learning' | 'shadow' | 'live'
  pictures: number
  glyphs: number
  shadowReadings: number
  shadowAccuracy: number
  liveAnswers: number
  liveAccuracy: number
  /** what must still happen before it can go live, in words */
  need: string[]
}

export function readerStatus(): ReaderStatus {
  const s = readState()
  const pictures = pictureCount()
  const glyphs = library().ch.length
  const mode: ReaderStatus['mode'] = s.liveOn ? 'live' : pictures >= 30 ? 'shadow' : 'learning'
  const need: string[] = []
  if (!s.liveOn) {
    if (pictures < MIN_PICTURES) need.push(`yana ${MIN_PICTURES - pictures} ta rasm oʻrganishi kerak`)
    if (s.shadow.length < MIN_SHADOW) need.push(`yana ${MIN_SHADOW - s.shadow.length} ta ishonchli oʻqish sinovi kerak`)
    else if (rate(s.shadow) < SHADOW_ACCURACY) need.push(`aniqligi ${Math.round(rate(s.shadow) * 100)} %: ${Math.round(SHADOW_ACCURACY * 100)} % kerak`)
  }
  return { mode, pictures, glyphs, shadowReadings: s.shadow.length, shadowAccuracy: Math.round(rate(s.shadow) * 100), liveAnswers: s.live.length, liveAccuracy: Math.round(rate(s.live) * 100), need }
}

