/**
 * The LOCAL reader of recaptcha.sud.uz's arithmetic picture («a op b»): pure parts only (the ONNX session is in lib/captcha-ocr).
 *
 * The model is ddddocr's general-purpose text-line recogniser (MIT, `common_old.onnx`: a CRNN with a CTC head over 8210 characters, trained by its author on
 * synthetic text, NOT on this site). Measured Nov 2026 on 144 real pictures labelled by hand: the right ANSWER 67 % of the time with the narrowing below
 * (53 % without it), 8 ms per picture on a CPU. What this file adds is what makes that number: the model may say any of 8210 characters, but this picture can
 * only hold digits and + - ×, so every other character is ignored and the look-alikes the model likes to answer with (`o` for 0, `i` for 1…) are mapped back.
 *
 * Preprocessing is the model's own (grey, scaled to 64 px high with Lanczos, 0..1) so the numbers match the Python original; tested against it.
 */
import { readExpression } from './captcha'

export interface Pixels {
  w: number
  h: number
  /** 3 bytes per pixel, R G B */
  rgb: Uint8Array
}

/** the height the model wants; the width follows the picture's aspect */
export const OCR_HEIGHT = 64

/** model output class index → the character it stands for in an arithmetic picture (everything else is ignored). Index 0 is the CTC blank. */
export const OCR_CHARS: Readonly<Record<number, string>> = {
  78: '2', 409: '7', 462: '-', 687: '0', 1614: '1', 2041: '1', 2089: '1', 2203: '8', 2382: '-', 2879: '9', 3466: '5', 3513: '-', 3963: '2', 4410: '1',
  4569: '-', 4730: '2', 5046: '+', 5225: '-', 5333: '-', 5378: '-', 5418: '0', 5806: '4', 5961: '6', 6160: '1', 6178: '+', 6386: '5', 6736: '-', 6749: '0',
  6939: '0', 6977: '5', 6979: '8', 7405: '9', 7721: '3', 7723: '+', 8119: '9',
}
// `×` is read as `-`: in 144 real pictures `×` never showed (one doubtful), while `-` is the commonest sign and the model confuses the two.

const CLASS_IDS = Object.keys(OCR_CHARS).map(Number)

// ---- preprocessing -------------------------------------------------------------------------------------------------------------------

const sinc = (x: number): number => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x))
const lanczos = (x: number): number => (x > -3 && x < 3 ? sinc(x) * sinc(x / 3) : 0)

/** one resampling pass along a line, the way Pillow's `resize(LANCZOS)` does it (support grows with the shrink factor, weights are normalised) */
function coefficients(inSize: number, outSize: number): Array<{ min: number; w: Float64Array }> {
  const scale = inSize / outSize
  const filterScale = Math.max(scale, 1)
  const support = 3 * filterScale
  const out: Array<{ min: number; w: Float64Array }> = []
  for (let i = 0; i < outSize; i++) {
    const center = (i + 0.5) * scale
    const min = Math.max(Math.trunc(center - support + 0.5), 0)
    const max = Math.min(Math.trunc(center + support + 0.5), inSize)
    const w = new Float64Array(max - min)
    let total = 0
    for (let x = 0; x < w.length; x++) {
      const v = lanczos((x + min - center + 0.5) / filterScale)
      w[x] = v
      total += v
    }
    if (total) for (let x = 0; x < w.length; x++) w[x] /= total
    out.push({ min, w })
  }
  return out
}

const clamp8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v))

/** resize one 8-bit channel (horizontal pass, then vertical, each rounded to 8 bits like Pillow) */
function resizeChannel(src: Uint8Array, w: number, h: number, ow: number, oh: number): Uint8Array {
  const hc = coefficients(w, ow)
  const mid = new Uint8Array(ow * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < ow; x++) {
      const { min, w: ws } = hc[x]
      let s = 0
      for (let k = 0; k < ws.length; k++) s += ws[k] * src[y * w + min + k]
      mid[y * ow + x] = clamp8(s)
    }
  }
  const vc = coefficients(h, oh)
  const out = new Uint8Array(ow * oh)
  for (let y = 0; y < oh; y++) {
    const { min, w: ws } = vc[y]
    for (let x = 0; x < ow; x++) {
      let s = 0
      for (let k = 0; k < ws.length; k++) s += ws[k] * mid[(min + k) * ow + x]
      out[y * ow + x] = clamp8(s)
    }
  }
  return out
}

/** the model's input: [1, 1, 64, width] floats in 0..1 (the picture scaled to 64 px high, grey) */
export function preprocess(p: Pixels): { data: Float32Array; width: number; height: number } {
  const height = OCR_HEIGHT
  const width = Math.max(1, Math.trunc(p.w * (height / p.h)))
  const chans = [0, 1, 2].map((c) => {
    const ch = new Uint8Array(p.w * p.h)
    for (let i = 0; i < ch.length; i++) ch[i] = p.rgb[i * 3 + c]
    return resizeChannel(ch, p.w, p.h, width, height)
  })
  const data = new Float32Array(width * height)
  for (let i = 0; i < data.length; i++) {
    // Pillow's «L» conversion: (19595 R + 38470 G + 7471 B + 0x8000) >> 16
    data[i] = ((19595 * chans[0][i] + 38470 * chans[1][i] + 7471 * chans[2][i] + 0x8000) >> 16) / 255
  }
  return { data, width, height }
}

// ---- decoding --------------------------------------------------------------------------------------------------------------------------

export interface OcrDecoded {
  /** what the model saw, narrowed to digits and signs (may be an invalid expression) */
  text: string
  /** the weakest emitted character's probability (0 when nothing was read) */
  confidence: number
}

/**
 * Greedy CTC decoding over a [steps, classes] block of raw model outputs, restricted to the characters a picture can hold. At each step the best ALLOWED class
 * is compared with the blank; a repeat of the previous class is one character.
 */
export function ocrDecode(logits: Float32Array, steps: number, classes: number): OcrDecoded {
  let text = ''
  let conf = 1
  let last = -1
  let emitted = 0
  for (let t = 0; t < steps; t++) {
    const row = t * classes
    let max = -Infinity
    for (let c = 0; c < classes; c++) if (logits[row + c] > max) max = logits[row + c]
    let sum = 0
    for (let c = 0; c < classes; c++) sum += Math.exp(logits[row + c] - max)
    const prob = (c: number): number => Math.exp(logits[row + c] - max) / sum
    let best = CLASS_IDS[0]
    let bestP = -1
    for (const c of CLASS_IDS) {
      const pc = prob(c)
      if (pc > bestP) {
        bestP = pc
        best = c
      }
    }
    if (bestP < prob(0)) {
      last = -1
      continue
    }
    if (best === last) continue
    text += OCR_CHARS[best]
    conf = Math.min(conf, bestP)
    emitted++
    last = best
  }
  return { text, confidence: emitted ? conf : 0 }
}

export interface OcrReading {
  expr: string
  answer: number
  confidence: number
}

/** the narrowed text as an arithmetic expression and its answer; null when it is not «number sign number» */
export function ocrReading(d: OcrDecoded): OcrReading | null {
  if (!/^\d{1,2}[+\-]\d{1,2}$/.test(d.text)) return null
  const e = readExpression(d.text)
  if (!e) return null
  return { expr: e.expr ?? d.text, answer: e.answer, confidence: d.confidence }
}
