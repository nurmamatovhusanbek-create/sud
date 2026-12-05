/**
 * The local reader against REAL pictures of recaptcha.sud.uz (fixtures from the site) and its gate: shadow → live, and the brakes.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sud-reader-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }))

const ocr = await import('../captcha-ocr')
const reader = await import('../captcha-reader')
const { decodePng } = await import('../captcha-png')

const FIX = path.join(import.meta.dir, 'fixtures', 'captcha')
const pic = (name: string): string => fs.readFileSync(path.join(FIX, name)).toString('base64')

beforeEach(() => reader.resetReaderForTests())

describe('the model and the pictures', () => {
  test('the bundled model is the one this code was written for', () => {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(process.cwd(), 'models', 'captcha', ocr.MODEL_FILE))).digest('hex')
    expect(sha).toBe(ocr.MODEL_SHA256)
  })
  test('a picture of the site decodes to 280×80', () => {
    const px = decodePng(Buffer.from(pic('2plus6.png'), 'base64'))
    expect([px?.w, px?.h]).toEqual([280, 80])
    expect(decodePng(Buffer.from('not a png'))).toBeNull()
  })
  test('real pictures are read, and the answer is calculated', async () => {
    for (const [file, expr, answer] of [['2plus6.png', '2+6', 8], ['9plus1.png', '9+1', 10], ['4minus3.png', '4-3', 1], ['6minus2.png', '6-2', 4]] as const) {
      const r = await ocr.ocrPredict(pic(file))
      expect(r?.expr).toBe(expr)
      expect(r?.answer).toBe(answer)
    }
  })
  test('it can be wrong: this picture says 8-7 and is read as 8-1 (the site would refuse it, the model is the fallback)', async () => {
    const r = await ocr.ocrPredict(pic('8minus7-misread.png'))
    expect(r?.answer).not.toBe(1)
  })
  test('rubbish is no reading, never an error', async () => {
    expect(await ocr.ocrPredict('')).toBeNull()
    expect(await ocr.ocrPredict(Buffer.from('not a png').toString('base64'))).toBeNull()
  })
})

describe('the gate', () => {
  test('SHADOW until there are enough comparisons and enough of them right; then LIVE', async () => {
    expect((await reader.readerStatus()).mode).toBe('shadow')
    expect(reader.mayAnswer()).toBe(false)
    for (let i = 0; i < reader.MIN_SHADOW - 1; i++) reader.recordShadow(true)
    expect(reader.mayAnswer()).toBe(false) // one comparison short
    reader.recordShadow(true)
    expect(reader.mayAnswer()).toBe(true)
    expect((await reader.readerStatus()).mode).toBe('live')
  })
  test('too few right keeps it in SHADOW', () => {
    for (let i = 0; i < 60; i++) reader.recordShadow(i % 3 === 0) // a third right
    expect(reader.mayAnswer()).toBe(false)
  })
  const goLive = (): void => {
    for (let i = 0; i < reader.MIN_SHADOW; i++) reader.recordShadow(true)
  }
  test('with the model\'s quota used up the reader may answer BEFORE it has proven itself, but the brakes still hold', () => {
    expect(reader.mayAnswer()).toBe(false) // still in shadow
    expect(reader.mayAnswerWithoutModel()).toBe(true) // the model is down: better than nothing
    const t0 = Date.now()
    for (let i = 0; i < reader.STREAK; i++) reader.recordLive(false, t0)
    expect(reader.mayAnswerWithoutModel(t0 + 1000)).toBe(false) // paused after a run of refusals
    expect(reader.mayAnswerWithoutModel(t0 + reader.PAUSE_MS + 1000)).toBe(true)
  })
  test('a reader that has proven itself may cause more refusals an hour, and says when it can go on while the models are out', () => {
    const t0 = Date.now()
    // not proven: the plain cap
    for (let i = 0; i < reader.HOURLY_CAP; i++) {
      reader.recordLive(false, t0 + i)
      reader.recordLive(true, t0 + i) // an accepted answer keeps the streak away
      reader.recordLive(true, t0 + i)
    }
    expect(reader.mayAnswerWithoutModel(t0 + 1000)).toBe(false) // 20 refused of 60 live answers: 67 % right is not «proven»: the plain cap holds
    // a proven one (≥ 80 % of its answers accepted)
    reader.resetReaderForTests()
    for (let i = 0; i < reader.MIN_SHADOW; i++) reader.recordShadow(true)
    for (let i = 0; i < reader.HOURLY_CAP + 5; i++) {
      reader.recordLive(false, t0 + i)
      for (let k = 0; k < 9; k++) reader.recordLive(true, t0 + i) // ≈ 90 % accepted
    }
    expect(reader.mayAnswerWithoutModel(t0 + 1000)).toBe(true) // past the plain cap of 20, under the proven one
    expect(reader.readerRestUntil(t0 + 1000)).toBe(0)
    // refusals up to the proven cap, with answers few enough that the cap is still the plain 80 (refused: 25 + 55 = 80; answered: ≈ 400)
    reader.resetReaderForTests()
    for (let i = 0; i < reader.MIN_SHADOW; i++) reader.recordShadow(true)
    for (let i = 0; i < reader.HOURLY_CAP_PROVEN; i++) {
      reader.recordLive(false, t0 + i)
      for (let k = 0; k < 3; k++) reader.recordLive(true, t0 + i)
    }
    for (let k = 0; k < 50; k++) reader.recordLive(true, t0 + 100) // the last 50 answers all accepted: proven
    expect(reader.mayAnswerWithoutModel(t0 + 5000)).toBe(false)
    // it says when the oldest refusal leaves the hour: minutes, not the models' day
    const rest = reader.readerRestUntil(t0 + 5000)
    expect(rest).toBeGreaterThan(t0 + 5000)
    expect(rest).toBeLessThanOrEqual(t0 + 61 * 60 * 1000)
    expect(reader.mayAnswerWithoutModel(rest + 1)).toBe(true)
  })
  test('a proven reader\'s cap grows with its answers: ordinary refusals of many download lanes never pause it', async () => {
    for (let i = 0; i < reader.MIN_SHADOW; i++) reader.recordShadow(true)
    const t0 = Date.now()
    for (let i = 0; i < 100; i++) {
      reader.recordLive(false, t0 + i * 1000)
      for (let k = 0; k < 11; k++) reader.recordLive(true, t0 + i * 1000) // 8 % refused, 1 200 answers an hour
    }
    expect(reader.mayAnswer(t0 + 101_000)).toBe(true) // 100 refused, above the plain 80
    const st = await reader.readerStatus(t0 + 101_000)
    expect(st.mode).toBe('live')
    expect(st.hourlyCap).toBeGreaterThan(100)
  })
  test('a run of refusals PAUSES it, and it comes back after the pause', async () => {
    goLive()
    const t0 = Date.now()
    for (let i = 0; i < reader.STREAK; i++) reader.recordLive(false, t0)
    expect(reader.mayAnswer(t0 + 1000)).toBe(false)
    expect((await reader.readerStatus(t0 + 1000)).mode).toBe('paused')
    expect(reader.mayAnswer(t0 + reader.PAUSE_MS + 1000)).toBe(true)
  })
  test('an accepted answer breaks a streak', () => {
    goLive()
    const t0 = Date.now()
    for (let i = 0; i < reader.STREAK - 1; i++) reader.recordLive(false, t0)
    reader.recordLive(true, t0)
    reader.recordLive(false, t0)
    expect(reader.mayAnswer(t0 + 1)).toBe(true)
  })
  test('the hourly cap of refused answers stops it until the hour has passed', () => {
    for (let i = 0; i < reader.MIN_SHADOW; i++) reader.recordShadow(i % 5 < 3) // 60 % right: live, but not «proven» (that one has the larger cap)
    const t0 = Date.now()
    for (let i = 0; i < reader.HOURLY_CAP; i++) {
      reader.recordLive(true, t0 + i) // accepted ones keep the streak and the demotion away
      reader.recordLive(false, t0 + i)
      reader.recordLive(true, t0 + i)
    }
    expect(reader.mayAnswer(t0 + 1000)).toBe(false)
    expect(reader.mayAnswer(t0 + 61 * 60 * 1000)).toBe(true)
  })
  test('refused far more often than accepted drops it back to SHADOW, and it must qualify again', async () => {
    goLive()
    for (let i = 0; i < 30; i++) reader.recordLive(i % 4 === 0) // a quarter accepted
    expect(reader.mayAnswer(Date.now() + 10 * 60 * 60 * 1000)).toBe(false)
    const s = await reader.readerStatus(Date.now() + 10 * 60 * 60 * 1000)
    expect(s.mode).toBe('shadow')
    expect(s.shadowReadings).toBe(0)
  })
})
