import { describe, expect, test } from 'bun:test'
import { challengeExpired, clampReaderTries, READER_FIRST_DEFAULT } from '../captcha-notes'

describe('challengeExpired: a slow model answered after the site\'s challenge ran out', () => {
  const t = Date.parse('2026-12-05T11:05:00Z')
  test('expired AND waited long: true', () => expect(challengeExpired('2026-12-05T11:04:50Z', t - 30_000, t)).toBe(true))
  test('expired by the site\'s clock but this computer waited only a moment: a clock that is off must not throw the answer away', () => expect(challengeExpired('2026-12-05T11:04:50Z', t - 2_000, t)).toBe(false))
  test('not expired: false', () => expect(challengeExpired('2026-12-05T11:05:30Z', t - 30_000, t)).toBe(false))
  test('no or unreadable expiry: false', () => {
    expect(challengeExpired('', t - 30_000, t)).toBe(false)
    expect(challengeExpired(undefined, t - 30_000, t)).toBe(false)
    expect(challengeExpired('soon', t - 30_000, t)).toBe(false)
  })
})

describe('clampReaderTries', () => {
  test('0 to 10, whole numbers; nonsense = the default', () => {
    expect(clampReaderTries(99)).toBe(10)
    expect(clampReaderTries(-4)).toBe(0)
    expect(clampReaderTries(3.4)).toBe(3)
    expect(clampReaderTries('x')).toBe(READER_FIRST_DEFAULT)
  })
})
