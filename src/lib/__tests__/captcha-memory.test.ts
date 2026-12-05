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
let modelQuota = false // the model answers 429 «per day» (the quota is used up)
let served: string | null = null
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const full = String(input)
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  if (full.startsWith('https://vlm.example.com/')) {
    modelCalls++
    if (modelQuota) return json(429, { error: { message: 'Quota exceeded for metric: requests PerDay' } })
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
const policy = await import('../captcha-policy')
const fix = (name: string): string => fs.readFileSync(path.join(import.meta.dir, 'fixtures', 'captcha', name)).toString('base64')

const png = (n: number) => Buffer.from(`not-a-real-png-${n}`).toString('base64') // the memory only hashes the bytes

beforeEach(() => {
  reader.resetReaderForTests()
  policy.setReaderFirstTries(0) // the tests that are not about «reader first» run the old way
  pictures = []
  truth = new Map()
  modelReply = '7-3'
  modelCalls = 0
  modelQuota = false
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

describe('the local reader in a token request', () => {
  const goLive = (): void => {
    for (let i = 0; i < reader.MIN_SHADOW; i++) reader.recordShadow(true)
  }
  test('in SHADOW the model answers and the reader is only compared with the answer the site accepted', async () => {
    const a = fix('4minus3.png')
    truth.set(a, 1)
    pictures = [a]
    modelReply = '4-3'
    expect(await getCaptchaToken(1)).toBe('tok-ok')
    expect(modelCalls).toBe(1)
    expect((await reader.readerStatus()).shadowReadings).toBe(1)
  })

  test('in LIVE the reader answers first and the model is not asked at all', async () => {
    goLive()
    const a = fix('2plus6.png')
    truth.set(a, 8)
    pictures = [a]
    modelReply = '9+9' // were the model asked, it would answer wrongly
    const before = mem.captchaStats()
    expect(await getCaptchaToken(1)).toBe('tok-ok')
    expect(modelCalls).toBe(0)
    const after = mem.captchaStats()
    expect(after.local_used).toBe(before.local_used + 1)
    expect(after.accepted_local).toBe(before.accepted_local + 1)
    expect(mem.recall(mem.pictureKey(a))?.answer).toBe(8) // kept, labelled, for later fine-tuning
  })

  test('after ONE refused local answer the rest of the request goes to the model, never back to the reader', async () => {
    goLive()
    const bad = fix('8minus7-misread.png') // read as 8-1; the site wants 1
    const good = fix('9plus1.png') // the reader would read this one right
    truth.set(bad, 1)
    truth.set(good, 10)
    pictures = [bad, good]
    modelReply = '9+1'
    const before = mem.captchaStats()
    expect(await getCaptchaToken(3)).toBe('tok-ok')
    expect(modelCalls).toBe(1) // only the second attempt, and only because the first local answer was refused
    const after = mem.captchaStats()
    expect(after.refused_local).toBe(before.refused_local + 1)
    expect(after.local_used).toBe(before.local_used + 1)
    expect(after.accepted_model).toBe(before.accepted_model + 1)
  })
})

describe('reader first: the paid model is the SECOND choice', () => {
  const goLive = (): void => {
    for (let i = 0; i < reader.MIN_SHADOW; i++) reader.recordShadow(true)
  }
  const fresh = (name: string, answer: number): string => {
    const b = fix(name)
    mem.forget(mem.pictureKey(b))
    truth.set(b, answer)
    return b
  }
  test('a picture the reader cannot read is NOT sent to the model: a new picture is asked for, and the reader answers that one', async () => {
    goLive()
    policy.setReaderFirstTries(5)
    const good = fresh('2plus6.png', 8)
    pictures = [png(501), png(502), good] // two the reader cannot read, then one it can
    modelReply = '9+9'
    const before = mem.captchaStats()
    expect(await getCaptchaToken(3)).toBe('tok-ok')
    expect(modelCalls).toBe(0)
    const after = mem.captchaStats()
    expect(after.reader_missed).toBe(before.reader_missed + 2)
    expect(after.accepted_local).toBe(before.accepted_local + 1)
  }, 20_000)
  test('after a refused reader answer the next picture goes to the reader again (not to the model)', async () => {
    goLive()
    policy.setReaderFirstTries(5)
    const bad = fix('8minus7-misread.png') // read as 8-1; the site wants 1
    const good = fresh('9plus1.png', 10)
    truth.set(bad, 1)
    pictures = [bad, good]
    modelReply = '9+1'
    expect(await getCaptchaToken(3)).toBe('tok-ok')
    expect(modelCalls).toBe(0)
  }, 20_000)
  test('when the reader\'s turns are used up the model answers (it is the fallback, not gone)', async () => {
    goLive()
    policy.setReaderFirstTries(2)
    const a = fresh('4minus3.png', 1)
    pictures = [png(511), png(512), a] // two unreadable pictures use the two turns; the third one the reader CAN read, so the model is still not needed
    expect(await getCaptchaToken(3)).toBe('tok-ok')
    expect(modelCalls).toBe(0)
    pictures = [png(513), png(514), png(515)]
    truth.set(png(515), 7)
    modelReply = '7+0'
    expect(await getCaptchaToken(3)).toBe('tok-ok')
    expect(modelCalls).toBe(1) // two turns on unreadable pictures, the third goes to the model
  }, 20_000)
  test('a reader that is not live gets no turns: the model answers at once, as before', async () => {
    policy.setReaderFirstTries(5)
    const a = fresh('4minus3.png', 1)
    pictures = [a]
    modelReply = '4-3'
    expect(await getCaptchaToken(1)).toBe('tok-ok')
    expect(modelCalls).toBe(1)
  })
  test('the setting is kept, defaults to 5, and is clamped', () => {
    expect(policy.setReaderFirstTries(99)).toBe(10)
    expect(policy.setReaderFirstTries(-3)).toBe(0)
    expect(policy.setReaderFirstTries(3)).toBe(3)
    expect(policy.readerFirstTries()).toBe(3)
  })
})

describe('the model\'s quota is used up and the local reader is all there is', () => {
  const readable = (name: string, answer: number): string => {
    const b = fix(name)
    mem.forget(mem.pictureKey(b)) // an earlier test may have stored it: a memory hit would hide what is tested here
    truth.set(b, answer)
    return b
  }
  test('the first call finds the quota used up: the reader takes the NEXT picture and the token comes (no waiting for tomorrow)', async () => {
    const a = readable('2plus6.png', 8)
    const b = readable('9plus1.png', 10)
    pictures = [a, b]
    modelQuota = true
    const before = mem.captchaStats().accepted_local
    expect(await getCaptchaToken(3)).toBe('tok-ok')
    expect(modelCalls).toBe(1) // asked once, found out, never asked again
    expect(mem.captchaStats().accepted_local).toBe(before + 1)
  })
  test('with the model already known to be out, the reader answers at once (even though it has not proven itself) and a refusal sends the next picture to the reader again', async () => {
    modelQuota = true
    pictures = Array.from({ length: 8 }, (_, i) => png(20 + i)) // with the model out the reader gets up to six pictures
    await getCaptchaToken(3).catch(() => {}) // the first one (pictures the reader cannot read) learns that the model is out
    const calls = modelCalls
    const wrong = fix('8minus7-misread.png')
    truth.set(wrong, 1) // the reader misreads this one: the site refuses it
    const good = readable('6minus2.png', 4)
    pictures = [wrong, good]
    expect(await getCaptchaToken(3)).toBe('tok-ok')
    expect(modelCalls).toBe(calls) // the model is not asked while it is frozen
  }, 20_000)
  test('when the reader cannot read the pictures either, the order gets the «reader missed» note (it is skipped, not waited for)', async () => {
    modelQuota = true
    pictures = Array.from({ length: 8 }, (_, i) => png(10 + i))
    await expect(getCaptchaToken(3)).rejects.toThrow('Mahalliy oʻqigich captchani yecha olmadi')
    expect(pictures.length).toBeLessThanOrEqual(2) // six pictures were tried before it gave up (not three)
  }, 20_000)
})

