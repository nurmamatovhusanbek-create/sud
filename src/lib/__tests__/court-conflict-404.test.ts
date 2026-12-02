/**
 * The administrative court's route (jadvalapi «CONFLICT»): a company with no administrative cases gets HTTP 404 {"message":"No claims found."} (read live, Dec 2026, with
 * TINs that have none). That is the API's own «no cases»: the search is COMPLETE and empty. Before, every such search said «INCOMPLETE: one or more sources failed».
 * A bare 404 (the load balancer's page) is still a glitch. The network is faked.
 */
import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const realPool = { ...(await import('@/lib/cf-worker-pool')) }
mock.module('@/lib/cf-worker-pool', () => ({
  getCfWorkerUrls: () => ['https://w1.example/', 'https://w2.example/'],
  createWorkerPool: () => ({ nextProxyUrl: (u: string) => u }),
  OriginHealthPool: class {
    recordSuccess() {}
    recordFailure() {}
  },
}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'conflict-404-'))
process.env.CASE_STORE_DIR = DIR
process.env.SUD_DB = path.join(DIR, 'sud.db')
const dbm = await import('../db')
const TIN = '309922251'

let answer: () => Response = () => new Response('', { status: 404 })
let asked = 0
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL) => {
  if (String(input).includes(`CONFLICT/findByTin/${TIN}`)) {
    asked++
    return answer()
  }
  return new Response('[]', { status: 404 })
}) as typeof fetch
afterAll(() => {
  mock.module('@/lib/cf-worker-pool', () => realPool)
  globalThis.fetch = realFetch
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})
const court = await import('../court-case')
const store = await import('../case-store')
beforeEach(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
  fs.mkdirSync(DIR, { recursive: true })
  store.forgetCaseStoreMemory()
  court.clearCourtCaseCache(TIN)
  asked = 0
})

test('the API\'s own «No claims found.» 404 is a COMPLETE empty answer on the administrative route', async () => {
  answer = () => new Response(JSON.stringify({ message: 'No claims found.', error: 'Not Found', statusCode: 404 }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  const r = await court.searchCourtCasesDetailed('administrative', 'tin', TIN)
  expect(r.cases).toEqual([])
  expect(r.incomplete).toBeFalsy()
})

test('a bare 404 (no such body) is still a glitch: the search is incomplete', async () => {
  answer = () => new Response('<html>404</html>', { status: 404 })
  const r = await court.searchCourtCasesDetailed('administrative', 'tin', TIN)
  expect(r.cases).toEqual([])
  expect(r.incomplete).toBe(true)
})

test('the body test', () => {
  expect(court.isNoClaimsBody('{"message":"No claims found.","error":"Not Found","statusCode":404}')).toBe(true)
  expect(court.isNoClaimsBody('<html>Not Found</html>')).toBe(false)
  expect(court.isNoClaimsBody('')).toBe(false)
})
