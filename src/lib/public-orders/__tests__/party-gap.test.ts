import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ResolvedParty } from '@/core/order-parties'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'party-gap-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
process.env.CASE_STORE_DIR = DIR
const dbm = await import('../../db')
const { saveCase } = await import('../party-store')
const { partiesGap } = await import('../party-gap')
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

const TIN = '207275139'
const P = (role: ResolvedParty['role'], name: string, o: Partial<ResolvedParty> = {}): ResolvedParty => ({ role, name, fold: name.toLowerCase(), idx: 0, tin: '', kind: 'company', tinSrc: '', conf: '', orgName: '', ...o })

describe('what the orders show for a scraped company that its own cases do not', () => {
  test('counts the cases where the company is a confirmed party and which of them are already among its found cases, bills or lists', () => {
    const db = dbm.getDb()
    db.prepare("INSERT INTO companies (tin, first_at) VALUES (?, 1)").run(TIN)
    // already known: one found case and one named by a bill
    db.prepare("INSERT INTO found_cases (court, tin, num, row, t) VALUES ('economic', ?, '4-1001-2600/1', '{}', 1)").run(TIN)
    db.prepare("INSERT INTO bills (tin, number, case_number) VALUES (?, 'b1', '4-1001-2600/2')").run(TIN)
    const mine = (o: Partial<ResolvedParty> = {}) => P('defendant', 'ANOR BANK AJ', { tin: TIN, tinSrc: 'orginfo', conf: 'exact', ...o })
    saveCase('4-1001-2600/1', 'economic', [mine()], 'done') // known (found)
    saveCase('4-1001-2600/2', 'economic', [mine({ tinSrc: 'known', conf: 'known' })], 'done') // known (bill)
    saveCase('4-1001-2600/3', 'economic', [mine()], 'done') // NEW
    saveCase('2-1002-2600/4', 'civil', [mine({ tinSrc: 'case', conf: 'given' })], 'done') // NEW, civil
    saveCase('4-1001-2600/5', 'economic', [mine({ conf: 'partial' })], 'done') // only a partial name match: counted apart
    saveCase('4-1001-2600/6', 'economic', [mine({ tin: '300000001' })], 'done') // another company
    saveCase('4-1001-2600/7', 'economic', [P('plaintiff', 'ANOR BANK AJ')], 'done') // no STIR: counts for nobody
    saveCase('4-1001-2600/8', 'economic', [], 'absent') // no page
    const g = partiesGap()
    expect(g.looked).toBe(7)
    expect(g.companies).toHaveLength(1)
    expect(g.companies[0]).toMatchObject({ tin: TIN, inOrders: 4, known: 2, missing: 2, partialMissing: 1, missingByCourt: { economic: 1, civil: 1 } })
  })

  test('a company with no order cases is left out; the list is longest-gap first', () => {
    const db = dbm.getDb()
    db.prepare("INSERT INTO companies (tin, first_at) VALUES ('111111111', 1)").run()
    expect(partiesGap().companies.map((c) => c.tin)).toEqual([TIN])
  })
})
