/**
 * Shared opponents (lib/shared-opponents): who stands against several of our companies, over a hand-made database.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-opponents-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
const dbm = await import('../db')
const { sharedOpponents } = await import('../shared-opponents')

const A = '200000001' // ours
const B = '200000002' // ours
const X = '300000001' // an opponent of both
const Y = '300000002' // an opponent of A only, in two cases
const Z = '300000003' // an opponent of A in one case

function ours(tin: string) {
  dbm.getDb().prepare('INSERT OR IGNORE INTO companies (tin, first_at) VALUES (?, 1)').run(tin)
}
/** a bill that names the case (so the case is the company's) */
let n = 0
function bill(tin: string, caseNumber: string) {
  dbm.getDb().prepare('INSERT INTO bills (tin, number, pass, status, case_number, payer, payer_tin) VALUES (?, ?, 0, ?, ?, ?, ?)').run(tin, `5${String(++n).padStart(11, '0')}`, 'PAID', caseNumber, tin === A ? 'A MCHJ' : 'B MCHJ', tin)
}
function party(caseNumber: string, role: string, tin: string, name: string, conf = 'exact', idx = 0) {
  dbm.getDb().prepare("INSERT INTO order_parties (case_number, role, idx, name, fold, kind, tin, conf) VALUES (?, ?, ?, ?, ?, 'company', ?, ?)").run(caseNumber, role, idx, name, name.toLowerCase(), tin, conf)
}

beforeEach(() => {
  dbm.closeDb()
  for (const f of fs.readdirSync(DIR)) fs.rmSync(path.join(DIR, f), { force: true })
  n = 0
  ours(A)
  ours(B)
})
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

describe('sharedOpponents', () => {
  test('an opponent of two of our companies is found with the cases each has against it; a one-off opponent is not', () => {
    bill(A, '4-1001-2601/1')
    bill(A, '4-1001-2601/2')
    bill(B, '4-1001-2602/9')
    bill(A, '4-1001-2603/5')
    party('4-1001-2601/1', 'defendant', X, 'X MCHJ')
    party('4-1001-2601/2', 'defendant', X, 'X MCHJ')
    party('4-1001-2602/9', 'plaintiff', X, 'X MCHJ')
    party('4-1001-2603/5', 'defendant', Z, 'Z MCHJ')
    const got = sharedOpponents()
    expect(got.map((o) => o.tin)).toEqual([X])
    expect(got[0]).toMatchObject({ name: 'X MCHJ', cases: 3, plaintiff: 1, defendant: 2 })
    expect(got[0]!.companies).toEqual([{ tin: A, name: 'A MCHJ', cases: 2 }, { tin: B, name: 'B MCHJ', cases: 1 }])
  })

  test('with minCompanies 1 an opponent that keeps coming back against ONE company is listed too', () => {
    bill(A, '4-1001-2601/1')
    bill(A, '4-1001-2601/2')
    bill(A, '4-1001-2603/5')
    party('4-1001-2601/1', 'defendant', Y, 'Y MCHJ')
    party('4-1001-2601/2', 'defendant', Y, 'Y MCHJ')
    party('4-1001-2603/5', 'defendant', Z, 'Z MCHJ')
    expect(sharedOpponents(2)).toEqual([])
    expect(sharedOpponents(1).map((o) => o.tin)).toEqual([Y])
  })

  test('only a confirmed STIR counts, our own companies are never their own opponents, and case numbers match whatever the spaces and case', () => {
    bill(A, '4-1001-2601/1')
    bill(B, '4-1001-2601/1')
    party('4-1001-2601/1', 'defendant', X, 'X MCHJ', 'partial') // a guess from part of a name: not counted
    party('4-1001-2601/1', 'plaintiff', B, 'B MCHJ', 'exact', 1) // our own company: not an opponent
    expect(sharedOpponents()).toEqual([])
    party('4-1001-2601/1', 'defendant', X, 'X MCHJ', 'exact', 2)
    dbm.getDb().prepare("UPDATE order_parties SET case_number = '4-1001-2601 /1' WHERE tin = ?").run(X)
    expect(sharedOpponents().map((o) => o.tin)).toEqual([X])
  })

  test('an empty database answers with nothing', () => {
    expect(sharedOpponents()).toEqual([])
  })
})
