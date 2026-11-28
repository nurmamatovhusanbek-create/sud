import { describe, expect, test } from 'bun:test'
import { addToLibrary, charRanges, classify, emptyLibrary, glyphsOf, inkMask, labelled, readPicture, VEC_LEN, type Library } from '../captcha-reader'
import { randomExpr, rng, synthPicture } from './captcha-synth'

const teach = (n: number, seed = 1): Library => {
  let lib = emptyLibrary()
  const r = rng(seed)
  for (let i = 0; i < n; i++) {
    const expr = randomExpr(r)
    const parts = labelled(synthPicture(expr, 1000 + i), expr)
    if (parts) for (const p of parts) lib = addToLibrary(lib, p.ch, p.v)
  }
  return lib
}

describe('finding the characters', () => {
  test('thin noise lines and dots are not characters; a picture splits into as many pieces as its expression has characters', () => {
    for (const expr of ['7-3', '10+4', '3×7', '5+10', '10-10']) {
      const px = synthPicture(expr, 7)
      const ranges = charRanges(inkMask(px), px.w, px.h)
      expect(ranges.length).toBe(expr.length)
    }
  })
  test('the labelled pieces carry the expression\'s characters in order, and a picture that does not split as the expression says teaches nothing', () => {
    const px = synthPicture('10+4', 3)
    const parts = labelled(px, '10+4')
    expect(parts?.map((p) => p.ch).join('')).toBe('10+4')
    expect(parts?.[0].v.length).toBe(VEC_LEN)
    expect(labelled(px, '1+4')).toBeNull() // four pieces, three characters
    expect(labelled(px, 'abc')).toBeNull()
    expect(glyphsOf({ w: 10, h: 10, rgb: new Uint8Array(300).fill(255) })).toEqual([])
  })
})

describe('naming a character from labelled examples', () => {
  test('no examples, no guess', () => {
    expect(classify(emptyLibrary(), new Uint8Array(VEC_LEN))).toBeNull()
  })
  test('a fresh picture of a known character is named after its nearest examples, with high agreement', () => {
    const lib = teach(60)
    const px = synthPicture('7+3', 9999)
    const guesses = (glyphsOf(px) ?? []).map((g) => classify(lib, g))
    expect(guesses.map((g) => g?.ch).join('')).toBe('7+3')
    expect(guesses.every((g) => g && g.share >= 0.8)).toBe(true)
  })
})

describe('reading a whole picture', () => {
  test('the expression is read and calculated; a confident reading is right (at least 97 % of 60 fresh pictures)', () => {
    const lib = teach(120)
    const r = rng(555)
    let right = 0
    let confidentRight = 0
    let confident = 0
    const N = 60
    for (let i = 0; i < N; i++) {
      const expr = randomExpr(r)
      const truth = Function(`return ${expr.replace('×', '*')}`)() as number
      const got = readPicture(synthPicture(expr, 50_000 + i), lib)
      if (got && got.answer === truth) right++
      if (got?.confident) {
        confident++
        if (got.answer === truth) confidentRight++
      }
    }
    expect(right / N).toBeGreaterThanOrEqual(0.9)
    expect(confident).toBeGreaterThan(N * 0.5)
    expect(confidentRight / confident).toBeGreaterThanOrEqual(0.97)
  })

  test('with too little to go on it does not guess: not an expression, too many pieces, an empty library', () => {
    expect(readPicture(synthPicture('7-3', 1), emptyLibrary())).toBeNull()
    const lib = teach(3)
    expect(readPicture({ w: 280, h: 80, rgb: new Uint8Array(280 * 80 * 3).fill(250) }, lib)).toBeNull() // a blank picture
  })
})
