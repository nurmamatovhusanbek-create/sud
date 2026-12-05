import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sameNameGroup, whyUnconfirmed } from '@/core/order-parties'
import { distinctiveName } from '@/core/classify'

mock.module('server-only', () => ({}))
// the same superset mock orginfo-fetch.test.ts installs (mock.module is process-wide in bun)
mock.module('@/lib/cf-worker-pool', () => ({
  getCfWorkerUrls: () => ['https://w1.example/'],
  createWorkerPool: () => ({ nextProxyUrl: (u: string) => u }),
  OriginHealthPool: class {
    recordSuccess() {}
    recordFailure() {}
  },
}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'party-lookup-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
process.env.CASE_STORE_DIR = DIR
process.env.PUBLIC_ORDERS_DIR = path.join(DIR, 'orders')
process.env.PUBLIC_ORDERS_BACKUP_DIR = path.join(DIR, 'orders-copy')
const dbm = await import('../../db')
const { saveCase, recheckUnconfirmed, writeName } = await import('../party-store')
const { listCases, lookupName } = await import('../party-job-real')

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

const card = (id: string, tin: string, name: string, finished = false) =>
  `<a class="card" href="/uz/organization/${id}/"><span class="badge bg-success"> ${tin} </span>${finished ? '<span class="badge bg-danger">Finished</span>' : ''}<h6 class="card-title">${name}</h6><span>01.02.2020</span></a>`
const page = (...cards: string[]) => `<html><body>${cards.join('')}${' '.repeat(600)}</body></html>`

describe('«GRAND MIR»: a short name lists dozens of companies, the exact one may be on a later page', () => {
  test('the next result pages are read until the company with EXACTLY that name shows up', async () => {
    const first = Array.from({ length: 10 }, (_, i) => card(`aa${i}`, `30000000${i}`, i === 0 ? '"GRAND MIR AIR" mas`uliyati cheklangan jamiyati' : `"GRAND MIR PLUS ${i}" mas'uliyati cheklangan jamiyati`, true))
    const second = [card('bb0', '305999999', '"GRAND MIR" mas`uliyati cheklangan jamiyati'), ...Array.from({ length: 9 }, (_, i) => card(`bc${i}`, `31000000${i}`, `"GRAND MIR TRADE ${i}" mas'uliyati cheklangan jamiyati`))]
    const urls: string[] = []
    globalThis.fetch = ((url: string | URL | Request) => {
      const u = String(url)
      urls.push(u)
      return Promise.resolve(new Response(page(...(u.includes('page=2') ? second : first)), { status: 200 }))
    }) as typeof fetch
    const r = await lookupName(`"GRAND MIR" MAS'ULIYATI CHEKLANGAN JAMIYAT`, true)
    expect('match' in r && r.match).toMatchObject({ kind: 'found', tin: '305999999', conf: 'exact' })
    expect(urls.filter((u) => u.includes('page=2')).length).toBe(1)
    expect(urls.some((u) => u.includes('page=3'))).toBe(false)
  })
})

describe('several companies with EXACTLY the court\'s name (Eriell, Roziya): grouped and left as they are', () => {
  const ERIELL = '"ERIELL OILFIELD SERVICES MIDDLE EAST DMCC" DOIMIY MUASSASASI'
  const eriellCands = ['207341705', '207344828', '207344978', '207359910', '207364874'].map((t) => `${t} ${ERIELL}`)
  const roziyaCands = ['200662793 "ROZIYA" mas‘uliyati cheklangan jamiyati', '200607456 "ROZIYA" mas`uliyati cheklangan jamiyati', '201564850 "ROZIYA" mas`uliyati cheklangan jamiyati (tugatilgan)']

  test('they are recognised by the names, not by the count; a name with other words in it is not one', () => {
    expect(sameNameGroup(ERIELL, eriellCands)).toBe(true)
    expect(sameNameGroup('"ROZIYA" MAS`ULIYATI CHEKLANGAN JAMIYAT', roziyaCands)).toBe(true)
    // only ONE alive company has the name (the other is a liquidated one or another company): not a group
    expect(sameNameGroup('"ROZIYA" MAS`ULIYATI CHEKLANGAN JAMIYAT', [roziyaCands[0]!, roziyaCands[2]!, '200000001 "ROZIYA PLUS" mas`uliyati cheklangan jamiyati'])).toBe(false)
    expect(sameNameGroup('"GRAND MIR" MCHJ', ['305131141 "GRAND MIR AIR" mas`uliyati cheklangan jamiyati', '206922204 "GRAND MIR BIZNES" mas\'uliyati cheklangan jamiyati'])).toBe(false)
    const g = { fold: 'f', name: ERIELL, kind: 'company' as const, conf: 'ambiguous' as const, parties: 5, cases: 5, candidates: eriellCands.join('\n'), askedAt: 1, elsewhere: 0 }
    expect(whyUnconfirmed(g)).toBe('sameName')
    expect(whyUnconfirmed({ ...g, name: 'OTHER MCHJ' })).toBe('ambiguousMany')
  })

  test('the recheck leaves them out (their answer stays), and asks the other unsettled names again', async () => {
    const P = (name: string, fold: string, conf: string) => ({ role: 'plaintiff' as const, name, fold, idx: 0, tin: '', kind: 'company' as const, tinSrc: '' as never, conf: conf as never, orgName: '' })
    saveCase('2-9-1/1', 'economic', [P(ERIELL, 'eriell', 'ambiguous')], 'done')
    saveCase('2-9-1/2', 'economic', [P('NOBODY MCHJ', 'nobody', 'none')], 'done')
    writeName('eriell', { name: ERIELL, tin: '', conf: 'ambiguous', orgName: '', candidates: eriellCands.join('\n'), at: 1 })
    writeName('nobody', { name: 'NOBODY MCHJ', tin: '', conf: 'none', orgName: '', candidates: '', at: 1 })
    recheckUnconfirmed()
    expect((await listCases('recheck')).map((c) => c.caseNumber)).toEqual(['2-9-1/2'])
    const left = dbm.getDb().prepare("SELECT fold FROM party_names WHERE tin = '' ORDER BY fold").all().map((r) => String(r.fold))
    expect(left).toEqual(['eriell']) // «nobody» was forgotten (asked again), the group stays
  })

  test('a name that has several companies of exactly its name is not searched again, even after the retry time', async () => {
    let calls = 0
    globalThis.fetch = (() => {
      calls++
      return Promise.resolve(new Response(page(), { status: 200 }))
    }) as unknown as typeof fetch
    writeName(distinctiveName(ERIELL), { name: ERIELL, tin: '', conf: 'ambiguous', orgName: '', candidates: eriellCands.join('\n'), at: 1 }) // asked long ago
    const r = await lookupName(ERIELL, true)
    expect('cached' in r && r.cached).toBe(true)
    expect(calls).toBe(0)
  })
})
