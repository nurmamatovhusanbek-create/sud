/**
 * A case opened BY NUMBER has no court the caller can trust (a search box, a chat link). `courtType=auto` lets the number's first digit order the guesses, and a case that
 * the first court does not have is looked for in the others before the answer is «not found». The court that had it is reported in `meta.courtType`.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

mock.module('server-only', () => ({}))
const realServed = { ...(await import('@/lib/served-case')) } // put back afterwards: a module mock outlives its file in one test process
afterAll(() => { mock.module('@/lib/served-case', () => realServed) })

const asked: string[] = []
let holder: string | null = null // the court that has the case
let failWith: string | null = null
mock.module('@/lib/served-case', () => ({
  hasCase: (d: { general: unknown }) => d.general !== null,
  servedCaseDetail: async (courtType: string) => {
    asked.push(courtType)
    if (failWith) throw new Error(failWith)
    return { data: { general: courtType === holder ? { caseStatus: 'x' } : null }, fetchedAt: 1, fromStore: false, stale: false, frozen: false }
  },
}))

const { GET } = await import('@/app/api/court-cases/route')
const { courtTypeCandidates } = await import('@/core/billing-format')

const get = async (q: string) => {
  const res = await GET(new NextRequest(`http://localhost:3000/api/court-cases?${q}`, { headers: { host: 'localhost:3000' } }))
  return { status: res.status, body: (await res.json()) as { ok: boolean; data?: { general: unknown }; meta?: { courtType?: string }; error?: string } }
}

beforeEach(() => {
  asked.length = 0
  holder = null
  failWith = null
})

describe('courtTypeCandidates', () => {
  test('the first digit orders the guesses and the others follow; never empty', () => {
    expect(courtTypeCandidates('1-1234/2025')[0]).toBe('criminal')
    expect(courtTypeCandidates('2-1102-2410/35270')).toEqual(['civil', 'administrative', 'economic'])
    expect(courtTypeCandidates('3-1/26')[0]).toBe('civil')
    expect(courtTypeCandidates('4-1001-2619/21743')).toEqual(['economic', 'civil', 'administrative'])
    expect(courtTypeCandidates('5-1/26')[0]).toBe('administrative')
    expect(courtTypeCandidates('9-1/26')).toEqual(['economic', 'civil', 'administrative'])
    expect(courtTypeCandidates('')).toEqual(['economic', 'civil', 'administrative'])
  })
})

describe('GET /api/court-cases?detail= with an unknown or wrong court', () => {
  test('auto: a civil number is asked in the civil court first, and says so', async () => {
    holder = 'civil'
    const r = await get('courtType=auto&detail=2-1102-2410%2F35270')
    expect(r.status).toBe(200)
    expect(asked).toEqual(['civil'])
    expect(r.body.meta?.courtType).toBe('civil')
  })

  test('a wrong court given by the caller (economic for a civil number) is not the end: the likely courts are tried, once each', async () => {
    holder = 'civil'
    const r = await get('courtType=economic&detail=2-1102-2410%2F35270')
    expect(asked).toEqual(['economic', 'civil'])
    expect(r.body.meta?.courtType).toBe('civil')
    expect(r.body.data?.general).not.toBeNull()
  })

  test('a case no court has is «not found» after every guess, reported against the first court asked', async () => {
    const r = await get('courtType=auto&detail=4-1001-2619%2F1')
    expect(asked).toEqual(['economic', 'civil', 'administrative'])
    expect(r.status).toBe(200)
    expect(r.body.data?.general).toBeNull()
  })

  test('a failing source stops the search (it says nothing about the case) and the error is the answer', async () => {
    failWith = 'jadval HTTP 503'
    const r = await get('courtType=auto&detail=2-1102-2410%2F35270')
    expect(asked).toEqual(['civil'])
    expect(r.status).toBe(502)
    expect(r.body.error).toContain('503')
  })

  test('a malformed number or an unknown court type is still refused', async () => {
    expect((await get('courtType=auto&detail=../../x')).status).toBe(400)
    expect((await get('courtType=bogus&detail=2-1102-2410%2F35270')).status).toBe(400)
    expect(asked).toEqual([])
  })
})
