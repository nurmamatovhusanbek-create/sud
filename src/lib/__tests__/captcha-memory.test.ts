/**
 * The captcha memory: the expression a model reads is calculated here, an answer the SITE accepted is kept with its picture, a remembered answer is used with no model
 * call, and a remembered answer the site refuses is forgotten. Network faked: the site's three captcha calls and the model's one.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sud-captcha-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
process.env.VLM_CONFIG_FILE = path.join(DIR, 'vlm.json')
fs.writeFileSync(process.env.VLM_CONFIG_FILE, JSON.stringify({ providers: [{ provider: 'custom', baseUrl: 'https://vlm.example.com/v1', model: 'm', apiKey: 'test-key-12345' }] }))

const realPool = { ...(await import('@/lib/cf-worker-pool')) } // put back afterwards: a module mock outlives its file in one test process
const WORKERS = ['https://w1.example/']
mock.module('@/lib/cf-worker-pool', () => ({
  getCfWorkerUrls: () => WORKERS,
  createWorkerPool: () => ({ nextProxyUrl: (u: string) => u }),
  OriginHealthPool: class {
    recordSuccess() {}
    recordFailure() {}
  },
}))

// the site: a picture per challenge (its bytes are the picture), accepting only the right answer
let pictures: string[] = [] // base64 of the next challenges, in order
let truth = new Map<string, number>() // picture → the answer the site accepts
let modelReply = '7-3'
let modelCalls = 0
let served: string | null = null
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const full = String(input)
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  if (full.startsWith('https://vlm.example.com/')) {
    modelCalls++
    return json(200, { choices: [{ message: { content: modelReply } }] })
  }
  const url = WORKERS.reduce((u, w) => (u.startsWith(w) ? u.slice(w.length) : u), full)
  if (url.includes('/pow/challenge')) return json(200, { challenge: 'abc', difficulty: 1, algorithm: 'sha256', expiresAt: '' })
  if (url.includes('/captcha/analyze')) {
    served = pictures.shift() ?? 'AAAA'
    return json(200, { token: null, score: 0.9, challengeRequired: true, challenge: { id: `c-${Math.random()}`, type: 'math', imageBase64: served, expiresAt: '' } })
  }
  if (url.includes('/challenge/solve')) {
    const sent = JSON.parse(String(init?.body ?? '{}')) as { answer: number }
    return sent.answer === truth.get(served ?? '') ? json(200, { success: true, token: 'tok-ok' }) : json(200, { success: false, attemptsRemaining: 2 })
  }
  return json(404, {})
}) as typeof fetch
afterAll(() => {
  globalThis.fetch = realFetch
  mock.module('@/lib/cf-worker-pool', () => realPool)
  fs.rmSync(DIR, { recursive: true, force: true })
})

const { readExpression, readCaptchaReply } = await import('@/core/captcha')
const { getCaptchaToken } = await import('../billing')
const mem = await import('../captcha-memory')
const reader = await import('../captcha-reader')
const { decodePng } = await import('../captcha-png')
const { encodePng } = await import('../vlm-test-image')
const { synthPicture, randomExpr, rng } = await import('@/core/__tests__/captcha-synth')
const truthOf = (expr: string): number => Function(`return ${expr.replace('×', '*')}`)() as number
/** a real PNG of a synthetic captcha (grey, 8 bit) as base64 */
const pngOf = (expr: string, seed: number): string => {
  const px = synthPicture(expr, seed)
  const g = new Uint8Array(px.w * px.h)
  for (let i = 0; i < g.length; i++) g[i] = px.rgb[i * 3]
  return encodePng(px.w, px.h, g).toString('base64')
}

const png = (n: number) => Buffer.from(`not-a-real-png-${n}`).toString('base64') // the memory only hashes the bytes

beforeEach(() => {
  pictures = []
  truth = new Map()
  modelReply = '7-3'
  modelCalls = 0
  served = null
})

describe('reading what the model says', () => {
  test('the expression is calculated here, in every spelling of the operator', () => {
    expect(readExpression('7-3')).toEqual({ answer: 4, expr: '7-3' })
    expect(readExpression('10 + 4')).toEqual({ answer: 14, expr: '10+4' })
    expect(readExpression('3×7')).toEqual({ answer: 21, expr: '3×7' })
    expect(readExpression('3 x 7 =')).toEqual({ answer: 21, expr: '3×7' })
    expect(readExpression('9 − 3')).toEqual({ answer: 6, expr: '9-3' })
    expect(readExpression('12÷4')).toEqual({ answer: 3, expr: '12÷4' })
    expect(readExpression('2-9')).toEqual({ answer: -7, expr: '2-9' })
  })
  test('a division that is not whole, or by zero, is not an answer; so is text without an expression', () => {
    expect(readExpression('7÷2')).toBeNull()
    expect(readExpression('7÷0')).toBeNull()
    expect(readExpression('no idea')).toBeNull()
  })
  test('a reply that is only a number still counts (the old way of asking), without an expression', () => {
    expect(readCaptchaReply('19')).toEqual({ answer: 19, expr: null })
    expect(readCaptchaReply('The answer is 4')).toEqual({ answer: 4, expr: null })
    expect(readCaptchaReply('')).toBeNull()
  })
})

describe('the memory', () => {
  test('a picture the site accepted is kept with its answer and expression; the model is asked once', async () => {
    const a = png(1)
    truth.set(a, 4)
    pictures = [a]
    expect(await getCaptchaToken(1)).toBe('tok-ok')
    expect(modelCalls).toBe(1)
    const key = mem.pictureKey(a)
    expect(mem.recall(key)).toEqual({ answer: 4, expr: '7-3' })
    const s = mem.captchaStats()
    expect(s).toMatchObject({ stored: 1, labelled: 1, model_calls: 1, accepted_model: 1, memory_hits: 0 })
  })

  test('the SAME picture again costs no model call, and counts as a hit', async () => {
    const a = png(1) // remembered by the previous test
    truth.set(a, 4)
    pictures = [a]
    modelReply = '9-9' // were the model asked, it would answer wrongly
    expect(await getCaptchaToken(1)).toBe('tok-ok')
    expect(modelCalls).toBe(0)
    expect(mem.captchaStats()).toMatchObject({ memory_hits: 1, hitPercent: 50 })
  })

  test('a misreading never enters: the site refused the model\'s answer, so nothing is kept', async () => {
    const b = png(2)
    truth.set(b, 4)
    pictures = [b, b, b]
    modelReply = '8-3' // wrong (the site wants 4)
    await getCaptchaToken(1).catch(() => {})
    expect(mem.recall(mem.pictureKey(b))).toBeNull()
    expect(mem.captchaStats().refused_model).toBeGreaterThanOrEqual(1)
  })

  test('a remembered answer the site refuses is forgotten at once', async () => {
    const c = png(3)
    mem.remember(mem.pictureKey(c), 'download', c, 99, '9+90') // a wrong memory (e.g. the site changed its mind)
    truth.set(c, 5)
    pictures = [c]
    await getCaptchaToken(1).catch(() => {})
    expect(mem.recall(mem.pictureKey(c))).toBeNull()
    expect(mem.captchaStats().refused_remembered).toBe(1)
  })

  test('the collection is bounded: past the limit the least recently useful pictures go', () => {
    for (let i = 0; i < mem.MAX_PICTURES + 5; i++) mem.remember(`k${i}`, 'x', png(1000 + i), 1, '1+0', 1_000 + i)
    expect(mem.captchaStats().stored).toBe(mem.MAX_PICTURES)
    expect(mem.recall('k0')).toBeNull() // the oldest went
    expect(mem.recall(`k${mem.MAX_PICTURES + 4}`)).not.toBeNull()
  })
})

describe('how often a token comes without a picture', () => {
  test('every analyze answer is counted per route, and the stats say the direct share', () => {
    expect(mem.routeKey(undefined)).toBe('default')
    expect(mem.routeKey('https://w1.example/')).toBe('w1.example')
    mem.countAnalyze('w9.example', true)
    mem.countAnalyze('w9.example', false)
    mem.countAnalyze('w9.example', false)
    mem.countAnalyze('w9.example', false)
    const r = mem.routeStats().find((x) => x.route === 'w9.example')
    expect(r).toMatchObject({ direct: 1, challenge: 3, directPercent: 25 })
  })
  test('a captcha session counts its analyze answer under the worker it ran on', async () => {
    const before = mem.routeStats().find((x) => x.route === 'w1.example')?.challenge ?? 0
    const a = png(77)
    truth.set(a, 4)
    pictures = [a]
    await getCaptchaToken(1, undefined, 'https://w1.example/')
    expect(mem.routeStats().find((x) => x.route === 'w1.example')?.challenge).toBe(before + 1)
  })
})


describe('the local reader: learning, shadow, live', () => {
  test('a PNG is decoded to the same pixels it was made from', () => {
    const px = synthPicture('7-3', 5)
    const g = new Uint8Array(px.w * px.h)
    for (let i = 0; i < g.length; i++) g[i] = px.rgb[i * 3]
    const back = decodePng(encodePng(px.w, px.h, g))
    expect(back).not.toBeNull()
    expect([back!.w, back!.h]).toEqual([px.w, px.h])
    expect(Buffer.from(back!.rgb).equals(Buffer.from(px.rgb))).toBe(true)
    expect(decodePng(Buffer.from('not a png'))).toBeNull()
  })

  test('it learns only from pictures the site accepted, labelled with the expression; no examples means no answer', () => {
    reader.resetReaderCacheForTests()
    expect(reader.predict(pngOf('7-3', 1))).toBeNull() // nothing learned yet
    expect(reader.readerStatus().mode).toBe('learning')
    const r = rng(42)
    let stored = 0
    for (let i = 0; i < 170; i++) {
      const expr = randomExpr(r)
      stored += reader.learn(`syn${i}`, pngOf(expr, 2000 + i), expr) > 0 ? 1 : 0
    }
    expect(stored).toBeGreaterThanOrEqual(150)
    expect(reader.learn('syn0', pngOf('1+1', 1), '1+1')).toBe(0) // a picture that already taught it teaches nothing twice
    expect(reader.learn('x', pngOf('1+1', 1), null)).toBe(0) // no expression, no label
    expect(reader.readerStatus()).toMatchObject({ mode: 'shadow' })
    const got = reader.predict(pngOf('6+9', 777_777))
    expect(got?.expr).toBe('6+9')
    expect(got?.answer).toBe(15)
  })

  test('it goes LIVE only after enough confident readings were right, and drops back to SHADOW when its answers are refused', () => {
    expect(reader.isLive()).toBe(false)
    for (let i = 0; i < 59; i++) reader.recordShadow(true)
    expect(reader.isLive()).toBe(false) // 59 is not enough
    reader.recordShadow(true)
    expect(reader.isLive()).toBe(true)
    // refused answers: 18 accepted, 4 refused = 82 % of 22 < 90 %
    for (let i = 0; i < 18; i++) reader.recordLive(true)
    expect(reader.isLive()).toBe(true)
    for (let i = 0; i < 4; i++) reader.recordLive(false)
    expect(reader.isLive()).toBe(false)
    expect(reader.readerStatus().shadowReadings).toBe(0) // it must prove itself again
  })

  test('in SHADOW the model still answers and the reader is only compared; in LIVE the model is not asked at all', async () => {
    // SHADOW: the model's answer is right, the reader's reading is compared with it
    const a = pngOf('8-5', 31_000)
    truth.set(a, 3)
    pictures = [a]
    modelReply = '8-5'
    const before = reader.readerStatus().shadowReadings
    expect(await getCaptchaToken(1)).toBe('tok-ok')
    expect(modelCalls).toBe(1)
    expect(reader.readerStatus().shadowReadings).toBe(before + 1)
    // LIVE: switch it on the honest way, then a picture is answered with no model call
    for (let i = 0; i < 60; i++) reader.recordShadow(true)
    expect(reader.isLive()).toBe(true)
    const b = pngOf('9+4', 32_000)
    truth.set(b, 13)
    pictures = [b]
    modelReply = '1+1' // were the model asked, it would answer wrongly
    modelCalls = 0
    expect(await getCaptchaToken(1)).toBe('tok-ok')
    expect(modelCalls).toBe(0)
    expect(mem.captchaStats().local_used).toBeGreaterThanOrEqual(1)
    // and a reader answer the site refuses is counted against it
    const c = pngOf('3+4', 33_000)
    truth.set(c, 99) // the site wants something else
    pictures = [c, c, c]
    await getCaptchaToken(1).catch(() => {})
    expect(mem.captchaStats().refused_local).toBeGreaterThanOrEqual(1)
  })
})
