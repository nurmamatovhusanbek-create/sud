/** The pure parts of the local captcha reader: preprocessing and narrowed CTC decoding. */
import { describe, expect, test } from 'bun:test'
import { OCR_CHARS, OCR_HEIGHT, ocrDecode, ocrReading, preprocess } from '../captcha-ocr'

const CLASSES = 8210
/** raw model outputs for a list of steps; a step is the class the model is sure about (0 = blank) */
function logits(steps: number[], strength = 12): Float32Array {
  const out = new Float32Array(steps.length * CLASSES).fill(-8)
  steps.forEach((c, t) => {
    out[t * CLASSES + c] = strength
  })
  return out
}
const ID = (ch: string): number => Number(Object.entries(OCR_CHARS).find(([, v]) => v === ch)![0])

describe('decoding', () => {
  test('characters are read in order, blanks separate repeats, a repeat without a blank is one character', () => {
    const one = ID('1')
    const zero = ID('0')
    const plus = ID('+')
    const four = ID('4')
    expect(ocrDecode(logits([one, one, zero, 0, plus, four, four]), 7, CLASSES).text).toBe('10+4')
    expect(ocrDecode(logits([four, 0, four]), 3, CLASSES).text).toBe('44')
  })
  test('look-alike letters the model prefers are read as the digits they stand for', () => {
    const o = 6939 // «o»
    const i = 2041 // «i»
    expect(ocrDecode(logits([i, o]), 2, CLASSES).text).toBe('10')
  })
  test('a class that a picture cannot hold is ignored, even when it is the model’s best guess', () => {
    const t = new Float32Array(2 * CLASSES).fill(-8)
    t[0] = 2 // blank
    t[1] = 20 // some Chinese character, far above everything
    t[CLASSES + 0] = 2
    t[CLASSES + ID('5')] = 6
    expect(ocrDecode(t, 2, CLASSES).text).toBe('5')
  })
  test('blank wins over a weak digit; confidence is the weakest character', () => {
    const t = new Float32Array(3 * CLASSES).fill(-8)
    t[ID('7')] = 9 // sure
    t[CLASSES + 0] = 4 // blank beats …
    t[CLASSES + ID('3')] = 3 // … this
    t[2 * CLASSES + ID('-')] = 2 // not sure at all
    t[2 * CLASSES + 0] = 0
    const d = ocrDecode(t, 3, CLASSES)
    expect(d.text).toBe('7-')
    expect(d.confidence).toBeLessThan(0.99)
    const blank = new Float32Array(2 * CLASSES).fill(-8)
    blank[0] = 5
    blank[CLASSES] = 5
    expect(ocrDecode(blank, 2, CLASSES)).toEqual({ text: '', confidence: 0 })
  })
})

describe('the expression', () => {
  test('number, sign, number is calculated; anything else is not an answer', () => {
    expect(ocrReading({ text: '10+4', confidence: 0.9 })).toEqual({ expr: '10+4', answer: 14, confidence: 0.9 })
    expect(ocrReading({ text: '9-9', confidence: 0.5 })?.answer).toBe(0)
    expect(ocrReading({ text: '5-', confidence: 0.9 })).toBeNull()
    expect(ocrReading({ text: '123+4', confidence: 0.9 })).toBeNull()
    expect(ocrReading({ text: '', confidence: 0 })).toBeNull()
  })
})

describe('preprocessing', () => {
  test('a 280×80 picture becomes 64 px high, 224 wide, values 0..1; a flat colour stays flat', () => {
    const w = 280
    const h = 80
    const rgb = new Uint8Array(w * h * 3).fill(255)
    const p = preprocess({ w, h, rgb })
    expect([p.width, p.height]).toEqual([224, OCR_HEIGHT])
    expect(p.data.length).toBe(224 * 64)
    expect(Math.min(...p.data)).toBeCloseTo(1, 5)
    rgb.fill(0)
    expect(Math.max(...preprocess({ w, h, rgb }).data)).toBe(0)
  })
  test('grey is Pillow’s weighting of the colour channels', () => {
    const rgb = new Uint8Array(8 * 8 * 3)
    for (let i = 0; i < 64; i++) {
      rgb[i * 3] = 200
      rgb[i * 3 + 1] = 100
      rgb[i * 3 + 2] = 50
    }
    const p = preprocess({ w: 8, h: 8, rgb })
    expect(p.data[0] * 255).toBeCloseTo(Math.floor((19595 * 200 + 38470 * 100 + 7471 * 50 + 0x8000) / 65536), 0)
  })
})
