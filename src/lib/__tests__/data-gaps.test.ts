/**
 * What is missing per company (lib/data-gaps), over a hand-made database.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'data-gaps-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
const dbm = await import('../db')
const { dataGaps, gapScore } = await import('../data-gaps')

const A = '200000001'
const B = '200000002'
let n = 0
const db = () => dbm.getDb()
const company = (tin: string, refreshedAt: number) => db().prepare('INSERT INTO companies (tin, first_at, refreshed_at) VALUES (?, 1, ?)').run(tin, refreshedAt)
const bill = (tin: string, caseNumber: string | null) =>
  db().prepare('INSERT INTO bills (tin, number, pass, status, case_number, payer, payer_tin) VALUES (?, ?, 0, ?, ?, ?, ?)').run(tin, `7${String(++n).padStart(11, '0')}`, 'PAID', caseNumber, tin === A ? 'A MCHJ' : 'B MCHJ', tin)
const looked = (cn: string) => db().prepare("INSERT INTO order_party_cases (case_number, court, state, at) VALUES (?, 'economic', 'done', 1)").run(cn)
const party = (cn: string, tin: string, kind = 'company', idx = 0) =>
  db().prepare("INSERT INTO order_parties (case_number, role, idx, name, fold, kind, tin, conf) VALUES (?, 'defendant', ?, 'X', 'x', ?, ?, 'exact')").run(cn, idx, kind, tin)

beforeEach(() => {
  dbm.closeDb()
  for (const f of fs.readdirSync(DIR)) fs.rmSync(path.join(DIR, f), { force: true })
  n = 0
})
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

describe('dataGaps', () => {
  test('counts bills without a case, cases not looked at and parties without a STIR, per company', () => {
    company(A, 1_700_000_000_000)
    company(B, 0)
    bill(A, '4-1001-2601/1')
    bill(A, '4-1001-2601/2')
    bill(A, null)
    bill(A, '')
    looked('4-1001-2601/1')
    party('4-1001-2601/1', '') // a company without a STIR
    party('4-1001-2601/1', '', 'person', 1) // a person never needs one
    party('4-1001-2601/1', '300000001', 'company', 2) // already has one
    const [a, b] = dataGaps()
    expect(a).toMatchObject({ tin: A, name: 'A MCHJ', bills: 4, billsWithoutCase: 2, cases: 2, casesNotLookedAt: 1, partiesWithoutStir: 1, billsComplete: false })
    expect(b).toMatchObject({ tin: B, bills: 0, billsWithoutCase: 0, cases: 0, casesNotLookedAt: 0, partiesWithoutStir: 0, refreshedAt: 0 })
  })

  test('a finished bills load is complete, and the case-number spelling does not matter when matching what was looked at', () => {
    company(A, 1)
    bill(A, '4-1001-2601/1')
    db().prepare('INSERT INTO bill_loads (tin, total_elements, total_pages, page_size, pass, pages_done, complete, stable, loaded_at) VALUES (?, 1, 1, 100, 0, 1, 1, 1, 5)').run(A)
    looked('4-1001-2601 /1')
    const [a] = dataGaps()
    expect(a).toMatchObject({ billsComplete: true, casesNotLookedAt: 0 })
  })

  test('the score puts a never refreshed or half loaded company first; a tidy one scores zero', () => {
    const base = { tin: A, name: '', refreshedAt: Date.now(), bills: 10, billsComplete: true, billsWithoutCase: 0, cases: 3, casesNotLookedAt: 0, partiesWithoutStir: 0 }
    expect(gapScore(base)).toBe(0)
    expect(gapScore({ ...base, refreshedAt: 0 })).toBe(3)
    expect(gapScore({ ...base, billsComplete: false })).toBe(2)
    expect(gapScore({ ...base, refreshedAt: Date.now() - 40 * 86_400_000, casesNotLookedAt: 2, partiesWithoutStir: 1, billsWithoutCase: 4 })).toBe(4)
    expect(gapScore({ ...base, bills: 0, billsComplete: false })).toBe(0) // no bills stored at all is not «half loaded»
  })

  test('no companies, nothing missing', () => {
    expect(dataGaps()).toEqual([])
  })
})
