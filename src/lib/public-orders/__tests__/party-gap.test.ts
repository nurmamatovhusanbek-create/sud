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
const { saveCase, recheckUnconfirmed, partyNameOfTin } = await import('../party-store')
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

  test('a company the app has nothing for (no bills, so no name) is named from the orders, in Latin, and says the app has not read it; a scraped one is not «unread»', () => {
    const db = dbm.getDb()
    db.prepare("INSERT INTO companies (tin, first_at) VALUES ('306866358', 1)").run()
    // the court spells it in Cyrillic; orginfo's registered name (Latin) wins over it
    saveCase('4-1001-2700/1', 'economic', [P('plaintiff', '«ПРОКАБ» МЧЖ', { tin: '306866358', tinSrc: 'orginfo', conf: 'exact', orgName: '"PROKAB" MCHJ' })], 'done')
    saveCase('4-1001-2700/2', 'economic', [P('plaintiff', '«ПРОКАБ» МЧЖ', { tin: '306866358', tinSrc: 'orginfo', conf: 'exact' })], 'done')
    expect(partyNameOfTin('306866358')).toBe('"PROKAB" MCHJ')
    expect(partyNameOfTin('999999999')).toBeNull()
    const g = partiesGap()
    const row = g.companies.find((c) => c.tin === '306866358')!
    expect(row).toMatchObject({ name: '"PROKAB" MCHJ', inOrders: 2, known: 0, missing: 2, unread: true })
    expect(g.companies.find((c) => c.tin === TIN)!.unread).toBe(false)
    // with no orginfo name the court's Cyrillic is shown in Latin
    dbm.getDb().prepare("UPDATE order_parties SET org_name = '' WHERE tin = '306866358'").run()
    expect(partiesGap().companies.find((c) => c.tin === '306866358')!.name).toMatch(/^"?PROKAB"? MCHJ|PROKAB/i)
  })

  test('«qayta tekshirish» forgets the names nobody could settle and marks their cases due again; settled companies and persons are left alone', () => {
    const db = dbm.getDb()
    db.exec('DELETE FROM order_parties; DELETE FROM party_names; DELETE FROM order_party_cases;')
    saveCase('2-1-27/1', 'economic', [P('plaintiff', 'OK MCHJ', { tin: '111111111', tinSrc: 'orginfo', conf: 'exact' })], 'done')
    saveCase('2-1-27/2', 'economic', [P('plaintiff', 'NOBODY MCHJ', { conf: 'none' })], 'done')
    saveCase('2-1-27/3', 'economic', [P('plaintiff', 'TWO MCHJ', { conf: 'ambiguous' }), P('defendant', 'Karimov Anvar Olimovich', { kind: 'person', idx: 1 })], 'done')
    saveCase('2-1-27/4', 'economic', [], 'absent')
    db.prepare("INSERT INTO party_names (fold, name, tin, conf, at) VALUES ('ok', 'OK', '111111111', 'exact', 1), ('nobody', 'NOBODY', '', 'none', 9), ('two', 'TWO', '', 'ambiguous', 9)").run()
    expect(recheckUnconfirmed()).toEqual({ cases: 2, names: 2 })
    const rows = db.prepare('SELECT case_number, state, at FROM order_party_cases ORDER BY case_number').all().map((r) => `${r.case_number} ${r.state} ${Number(r.at) === 0 ? 'due' : 'kept'}`)
    expect(rows).toEqual(['2-1-27/1 done kept', '2-1-27/2 error due', '2-1-27/3 error due', '2-1-27/4 absent kept'])
    expect(db.prepare('SELECT fold FROM party_names').all().map((r) => r.fold)).toEqual(['ok'])
    expect(db.prepare('SELECT COUNT(*) n FROM order_parties').get()?.n).toBe(4) // the parties stay until the new look replaces them
    expect(recheckUnconfirmed()).toEqual({ cases: 2, names: 0 }) // pressed again before any run: the two are still waiting, and nothing new to forget
  })
})
