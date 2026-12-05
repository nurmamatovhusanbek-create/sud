import { beforeEach, describe, expect, mock, test } from 'bun:test'
import crypto from 'node:crypto'

mock.module('server-only', () => ({}))
const { solvePowNative, leadingZeroBits } = await import('../pow')
const { resetNativeForTests, nativeFailure } = await import('../load')

const bits = (challenge: string, nonce: number) => leadingZeroBits(crypto.createHash('sha256').update(challenge + nonce).digest())

/** the JS loop of lib/billing.ts, the reference */
function jsSolve(challenge: string, difficulty: number): number {
  for (let n = 0; ; n++) if (bits(challenge, n) >= difficulty) return n
}

beforeEach(() => {
  delete process.env.SUD_NATIVE
  resetNativeForTests()
})

describe('the Rust proof-of-work', () => {
  test('it finds the SAME nonce as the JS loop (the smallest one), for several difficulties and challenges', () => {
    for (const d of [0, 1, 4, 8, 12, 16]) {
      for (const ch of ['abc', crypto.randomBytes(32).toString('hex'), '06460b610f584e87f64412eb2705bcdd38a1bbcb3d68d71b842ebff426a9b344']) {
        const got = solvePowNative(ch, d)
        expect(got).not.toBeNull()
        expect(got).toBe(jsSolve(ch, d))
      }
    }
  })
  test('the answer meets the difficulty the site checks', () => {
    const ch = crypto.randomBytes(32).toString('hex')
    const n = solvePowNative(ch, 16)!
    expect(bits(ch, n)).toBeGreaterThanOrEqual(16)
  })
  test('nothing found within the tries → null (the caller runs its own loop)', () => {
    expect(solvePowNative('x', 40, 1000)).toBeNull()
  })
  test('a challenge too long for the module, or a silly difficulty → null', () => {
    expect(solvePowNative('x'.repeat(600), 4)).toBeNull()
    expect(solvePowNative('x', -1)).toBeNull()
    expect(solvePowNative('x', Number.NaN)).toBeNull()
  })
  test('SUD_NATIVE=0 switches it off', () => {
    process.env.SUD_NATIVE = '0'
    resetNativeForTests()
    expect(solvePowNative('abc', 4)).toBeNull()
  })
  test('a file that does not match its pin is refused, not run', async () => {
    const fs = (await import('node:fs')).default
    const real = fs.readFileSync
    const spy = (await import('bun:test')).spyOn(fs, 'readFileSync').mockImplementation(((p: unknown, ...a: unknown[]) => {
      const b = (real as (...x: unknown[]) => Buffer)(p, ...a)
      return String(p).endsWith('pow.wasm') ? Buffer.concat([b, Buffer.from([0])]) : b
    }) as typeof fs.readFileSync)
    try {
      resetNativeForTests()
      expect(solvePowNative('abc', 4)).toBeNull()
      expect(nativeFailure('pow')).toContain('SHA-256')
    } finally {
      spy.mockRestore()
    }
  })
})
