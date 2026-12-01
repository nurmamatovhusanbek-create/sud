import { describe, expect, test } from 'bun:test'
import { classifyVlmHttp, keyHint, nextPacificMidnight, normalizeBaseUrl, presetOf, quotaReset, validateVlmInput, VLM_PRESETS } from '../vlm'

describe('vlm presets', () => {
  test('every preset with a URL is a valid base URL', () => {
    for (const p of VLM_PRESETS.filter((x) => x.baseUrl)) expect(normalizeBaseUrl(p.baseUrl)).toBe(p.baseUrl)
  })
  test('unknown provider falls back to custom', () => {
    expect(presetOf('custom').baseUrl).toBe('')
  })
})

describe('normalizeBaseUrl', () => {
  test('strips trailing slash', () => expect(normalizeBaseUrl('https://api.groq.com/openai/v1/')).toBe('https://api.groq.com/openai/v1'))
  test.each(['http://api.x.com/v1', 'https://127.0.0.1/v1', 'https://localhost/v1', 'https://u:p@api.x.com/v1', 'https://api.x.com/v1?a=1', 'https://api.x.internal/v1', 'ftp://a.b', 'nope'])('refuses %s', (u) => {
    expect(normalizeBaseUrl(u)).toBeNull()
  })
})

describe('validateVlmInput', () => {
  const good = { provider: 'groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'm-1', apiKey: 'gsk_abcdefgh' } as const
  test('accepts a good setting and trims the key', () => {
    const r = validateVlmInput({ ...good, apiKey: ' gsk_abcdefgh ' })
    expect(r.ok && r.value.apiKey).toBe('gsk_abcdefgh')
  })
  test.each([
    [{ provider: 'x' }, 'bad_provider'],
    [{ baseUrl: 'http://a.b' }, 'bad_url'],
    [{ model: '' }, 'no_model'],
    [{ model: 'a b' }, 'no_model'],
    [{ apiKey: '' }, 'no_key'],
    [{ apiKey: 'short' }, 'bad_key'],
    [{ apiKey: 'has space inside' }, 'bad_key'],
    [{ apiKey: 'line\nbreak1234' }, 'bad_key'],
  ] as [object, string][])('refuses %j', (patch, error) => {
    const r = validateVlmInput({ ...good, ...patch } as never)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(String(r.error)).toBe(error)
  })
})

test('keyHint never shows more than the last four characters', () => {
  expect(keyHint('gsk_abcdefgh1234')).toBe('••••1234')
  expect(keyHint('short')).toBe('••••')
})

describe('classifyVlmHttp', () => {
  test('keys, limits', () => {
    expect(classifyVlmHttp(401, '')).toBe('bad_key')
    expect(classifyVlmHttp(403, '')).toBe('bad_key')
    expect(classifyVlmHttp(429, '')).toBe('rate_limited')
  })
  test('model not found', () => {
    expect(classifyVlmHttp(404, '')).toBe('bad_model')
    expect(classifyVlmHttp(400, '{"error":{"message":"The model `x` does not exist"}}')).toBe('bad_model')
  })
  test('a text-only model refusing an image', () => {
    expect(classifyVlmHttp(400, '{"error":{"message":"image input is not supported by this model"}}')).toBe('not_vision')
    expect(classifyVlmHttp(400, 'messages[0].content: unsupported content type image_url')).toBe('not_vision')
  })
  test('anything else', () => {
    expect(classifyVlmHttp(500, 'boom')).toBe('http_error')
  })
})

describe('when a quota comes back', () => {
  const GOOGLE_DAY = JSON.stringify([{ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }, { retryDelay: '37s' }] } }])
  const GOOGLE_MIN = JSON.stringify([{ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }, { retryDelay: '37s' }] } }])
  test('Pacific midnight: 13:00 in Tashkent in winter, 12:00 in summer', () => {
    const winter = Date.UTC(2026, 11, 1, 6, 30) // 11:30 Tashkent
    expect(new Date(nextPacificMidnight(winter)).toISOString()).toBe('2026-12-01T08:00:00.000Z')
    const summer = Date.UTC(2026, 6, 1, 6, 30)
    expect(new Date(nextPacificMidnight(summer)).toISOString()).toBe('2026-07-01T07:00:00.000Z')
    // just after midnight there: a full day to wait
    expect(new Date(nextPacificMidnight(Date.UTC(2026, 11, 1, 8, 5))).toISOString()).toBe('2026-12-02T08:00:00.000Z')
  })
  test('a per-day 429 waits for that midnight, a per-minute one for the retryDelay it names', () => {
    const now = Date.UTC(2026, 11, 1, 6, 30)
    expect(quotaReset(429, GOOGLE_DAY, now)).toEqual({ until: Date.UTC(2026, 11, 1, 8, 0), daily: true })
    expect(quotaReset(429, GOOGLE_MIN, now)).toEqual({ until: now + 38_000, daily: false })
    expect(quotaReset(429, 'slow down', now)).toBeNull()
    expect(quotaReset(500, GOOGLE_DAY, now)).toBeNull()
  })
})
