/**
 * A LOCAL reader for the arithmetic captcha of recaptcha.sud.uz (pure: it works on decoded pixels, no I/O). The picture is «a op b» (digits 1 to 10, + - ×) in
 * a random font and colour with thin noise lines and dots over it. The reader finds the dark, thick glyphs, cuts the picture into one range of columns per
 * character, describes each character by a small density grid and names it by its nearest labelled examples (kNN). The examples come from the captcha memory:
 * pictures the SITE accepted an answer for, with the expression a model read, so the reader teaches itself from the model it is meant to replace.
 *
 * Nothing here decides whether the reader may answer: that is the caller's gate (lib/captcha-reader: shadow mode first, live only once it has proven itself).
 */
import { readExpression } from './captcha'

export interface Pixels {
  w: number
  h: number
  /** 3 bytes per pixel, R G B */
  rgb: Uint8Array
}

/** the side of a glyph's density grid, and the length of its feature vector (grid + height + width + vertical centre) */
export const GRID = 14
export const VEC_LEN = GRID * GRID + 3

const DARK = 100 // luminance below this is ink
const MIN_GAP = 3 // columns without ink that separate two characters
const MIN_WIDTH = 3

const lum = (p: Pixels, x: number, y: number): number => {
  const i = (y * p.w + x) * 3
  return 0.299 * p.rgb[i] + 0.587 * p.rgb[i + 1] + 0.114 * p.rgb[i + 2]
}

/** ink = dark pixels, then an OPENING (erode, dilate by one pixel): strokes of a glyph survive, one-pixel noise lines and dots do not */
export function inkMask(p: Pixels): Uint8Array {
  const { w, h } = p
  const m = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m[y * w + x] = lum(p, x, y) < DARK ? 1 : 0
  const e = new Uint8Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let ok = 1
      for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1; dx++) if (!m[(y + dy) * w + x + dx]) { ok = 0; break }
      e[y * w + x] = ok
    }
  }
  const o = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!e[y * w + x]) continue
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx
        const yy = y + dy
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) o[yy * w + xx] = 1
      }
    }
  }
  return o
}

/** the column ranges of the characters: runs of columns that hold ink, runs closer than the gap are one character */
export function charRanges(mask: Uint8Array, w: number, h: number): Array<[number, number]> {
  const col = new Array<number>(w).fill(0)
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) col[x] += mask[y * w + x]
  const out: Array<[number, number]> = []
  let start = -1
  let last = -1
  for (let x = 0; x < w; x++) {
    if (col[x] >= 2) {
      if (start < 0) start = x
      last = x
    } else if (start >= 0 && x - last > MIN_GAP) {
      out.push([start, last])
      start = -1
    }
  }
  if (start >= 0) out.push([start, last])
  return out.filter(([a, b]) => b - a + 1 >= MIN_WIDTH)
}

/** the feature vector of one character (values 0..255): a density grid of its own bounding box, then its height, width and vertical centre */
export function glyphVector(mask: Uint8Array, w: number, h: number, [x0, x1]: [number, number]): Uint8Array | null {
  let y0 = h
  let y1 = -1
  for (let x = x0; x <= x1; x++) for (let y = 0; y < h; y++) if (mask[y * w + x]) { if (y < y0) y0 = y; if (y > y1) y1 = y }
  if (y1 < 0) return null
  const gw = x1 - x0 + 1
  const gh = y1 - y0 + 1
  const cells = new Float32Array(GRID * GRID)
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!mask[y * w + x]) continue
      cells[Math.min(GRID - 1, Math.floor(((y - y0) / gh) * GRID)) * GRID + Math.min(GRID - 1, Math.floor(((x - x0) / gw) * GRID))] += 1
    }
  }
  const per = Math.max(1, (gw / GRID) * (gh / GRID))
  const v = new Uint8Array(VEC_LEN)
  for (let i = 0; i < GRID * GRID; i++) v[i] = Math.round(Math.min(1, cells[i] / per) * 255)
  v[GRID * GRID] = Math.round(Math.min(1, gh / 40) * 255)
  v[GRID * GRID + 1] = Math.round(Math.min(1, gw / 40) * 255)
  v[GRID * GRID + 2] = Math.round(Math.min(1, (y0 + y1) / 2 / h) * 255)
  return v
}

/** every character of a picture as a vector, left to right (null when a range holds no ink) */
export function glyphsOf(p: Pixels): Uint8Array[] | null {
  const mask = inkMask(p)
  const out: Uint8Array[] = []
  for (const r of charRanges(mask, p.w, p.h)) {
    const v = glyphVector(mask, p.w, p.h, r)
    if (!v) return null
    out.push(v)
  }
  return out
}

// ---- the examples and the nearest-neighbour vote -------------------------------------------------------------------------------------

export interface Library {
  /** the character of example i */
  ch: string[]
  /** every example's vector, one after another (VEC_LEN bytes each) */
  vec: Uint8Array
}

export const emptyLibrary = (): Library => ({ ch: [], vec: new Uint8Array(0) })

export function addToLibrary(lib: Library, ch: string, v: Uint8Array): Library {
  const vec = new Uint8Array(lib.vec.length + VEC_LEN)
  vec.set(lib.vec)
  vec.set(v, lib.vec.length)
  return { ch: [...lib.ch, ch], vec }
}

/** the characters a picture can show */
export const CHARS = '0123456789+-×'
const K = 3

export interface GlyphGuess {
  ch: string
  /** the weighted share of the winning character among the K nearest examples (0..1) */
  share: number
  /** the squared distance to the nearest example, in units of a 0..1 vector */
  d1: number
}

/** The character a vector most looks like. Weights are 1 / (1 + distance), so a near example counts for more. Null when there are no examples. */
export function classify(lib: Library, v: Uint8Array, skip?: (i: number) => boolean): GlyphGuess | null {
  const n = lib.ch.length
  if (!n) return null
  const best: Array<{ d: number; ch: string }> = []
  for (let i = 0; i < n; i++) {
    if (skip?.(i)) continue
    let s = 0
    const o = i * VEC_LEN
    for (let j = 0; j < VEC_LEN; j++) {
      const d = lib.vec[o + j] - v[j]
      s += d * d
    }
    const d = s / (255 * 255)
    if (best.length < K || d < best[best.length - 1].d) {
      best.push({ d, ch: lib.ch[i] })
      best.sort((a, b) => a.d - b.d)
      if (best.length > K) best.pop()
    }
  }
  if (!best.length) return null
  const votes = new Map<string, number>()
  let total = 0
  for (const b of best) {
    const w = 1 / (1 + b.d)
    votes.set(b.ch, (votes.get(b.ch) ?? 0) + w)
    total += w
  }
  const [ch, vv] = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]
  return { ch, share: vv / total, d1: best[0].d }
}

/** a character is trusted when most of its neighbours agree and the nearest one really looks like it (calibrated on labelled pictures: 99 % precision at 65 % coverage with 35 pictures) */
export const TRUST_SHARE = 0.8
export const TRUST_DISTANCE = 25

export interface LocalReading {
  expr: string
  answer: number
  /** every character was trusted */
  confident: boolean
  /** the weakest character's share and nearest distance (for the logs) */
  worstShare: number
  worstDistance: number
}

/** Read a picture: find the characters, name each, check the result is an expression `a op b`, calculate it. Null when it cannot (no examples, a strange number of characters, not an expression). */
export function readPicture(p: Pixels, lib: Library): LocalReading | null {
  const glyphs = glyphsOf(p)
  if (!glyphs || glyphs.length < 3 || glyphs.length > 5) return null
  let text = ''
  let confident = true
  let worstShare = 1
  let worstDistance = 0
  for (const g of glyphs) {
    const guess = classify(lib, g)
    if (!guess) return null
    text += guess.ch
    worstShare = Math.min(worstShare, guess.share)
    worstDistance = Math.max(worstDistance, guess.d1)
    if (guess.share < TRUST_SHARE || guess.d1 > TRUST_DISTANCE) confident = false
  }
  if (!/^\d{1,2}[+\-×]\d{1,2}$/.test(text)) return null
  const e = readExpression(text)
  if (!e) return null
  return { expr: e.expr ?? text, answer: e.answer, confident, worstShare, worstDistance }
}

/** The labelled characters of a picture whose expression is known: one per character, in order; null when the picture does not split into as many characters as the expression has. */
export function labelled(p: Pixels, expr: string): Array<{ ch: string; v: Uint8Array }> | null {
  const text = expr.replace(/\s+/g, '')
  if (!/^\d{1,2}[+\-×]\d{1,2}$/.test(text)) return null
  const glyphs = glyphsOf(p)
  if (!glyphs || glyphs.length !== text.length) return null
  return glyphs.map((v, i) => ({ ch: text[i], v }))
}
