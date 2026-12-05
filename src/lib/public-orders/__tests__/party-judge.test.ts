import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ResolvedParty } from '@/core/order-parties'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'party-judge-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
process.env.CASE_STORE_DIR = DIR
const dbm = await import('../../db')
const { saveCase, readName, sureStirOfFold } = await import('../party-store')
const { applyJudgement, countForFold, listUnresolved, nameOfFold } = await import('../party-judge')
const { partiesGap } = await import('../party-gap')
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

const P = (role: ResolvedParty['role'], name: string, o: Partial<ResolvedParty> = {}): ResolvedParty => ({ role, name, fold: name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), idx: 0, tin: '', kind: 'company', tinSrc: '', conf: '', orgName: '', ...o })

describe('the person as judge', () => {
  test('lists the unsettled company names, the most frequent first, and signs the typed STIR on EVERY party of that name', () => {
    const big = '"ASKLEPIY" MAS`ULIYATI CHEKLANGAN JAMIYAT XORIJIY KORXONA'
    for (let i = 0; i < 5; i++) saveCase(`4-1001-2800/${i}`, 'economic', [P('plaintiff', big, { conf: 'none' }), P('defendant', 'Karimov Anvar Olimovich', { kind: 'person', idx: 1 })], 'done')
    saveCase('4-1001-2800/9', 'economic', [P('plaintiff', 'TWO MCHJ', { conf: 'ambiguous' })], 'done')
    saveCase('4-1001-2800/10', 'economic', [P('plaintiff', 'DONE MCHJ', { tin: '111111111', tinSrc: 'orginfo', conf: 'exact' })], 'done')
    dbm.getDb().prepare("INSERT INTO party_names (fold, name, tin, conf, candidates, at) VALUES (?, 'TWO', '', 'ambiguous', '300000001 TWO MCHJ\n300000002 TWO-2 MCHJ', 1)").run(P('plaintiff', 'TWO MCHJ').fold)

    const l = listUnresolved({})
    expect(l.total).toBe(2)
    expect(l.rows.map((r) => [r.name, r.parties, r.cases])).toEqual([[big, 5, 5], ['TWO MCHJ', 1, 1]])
    expect(l.rows[0]!.queries[0]).toBe("ASKLEPIY MAS'ULIYATI CHEKLANGAN JAMIYAT") // what the app types into orginfo
    expect(l.rows[1]!.candidates).toEqual(['300000001 TWO MCHJ', '300000002 TWO-2 MCHJ'])
    expect(listUnresolved({ q: 'two' }).rows.map((r) => r.name)).toEqual(['TWO MCHJ'])
    expect(listUnresolved({ q: 'nobody' }).total).toBe(0)
    expect(listUnresolved({ limit: 1, offset: 1 }).rows.map((r) => r.name)).toEqual(['TWO MCHJ'])

    const fold = l.rows[0]!.fold
    expect(countForFold(fold)).toEqual({ parties: 5, cases: 5 })
    expect(nameOfFold(fold)).toBe(big)
    expect(applyJudgement(fold, '200712872', '"ASKLEPIY" mas`uliyati cheklangan jamiyati', big, 1000)).toEqual({ parties: 5, cases: 5 })
    const rows = dbm.getDb().prepare("SELECT tin, tin_src, conf, org_name FROM order_parties WHERE fold = ?").all(fold)
    expect(rows).toHaveLength(5)
    expect(rows.every((r) => r.tin === '200712872' && r.conf === 'manual' && r.tin_src === 'orginfo' && String(r.org_name).startsWith('"ASKLEPIY"'))).toBe(true)
    // the person is not touched, nor the other names; the name is remembered for the cases that come later
    expect(dbm.getDb().prepare("SELECT COUNT(*) n FROM order_parties WHERE kind = 'person' AND tin = ''").get()?.n).toBe(5)
    expect(listUnresolved({}).rows.map((r) => r.name)).toEqual(['TWO MCHJ'])
    expect(readName(fold)).toMatchObject({ tin: '200712872', conf: 'manual' })
    // pressing yes again settles nothing more
    expect(applyJudgement(fold, '200712872', 'x', big)).toEqual({ parties: 0, cases: 0 })
  })

  test('a confirmed STIR is a SURE one: the cases show up for that company in the new-cases count', () => {
    const db = dbm.getDb()
    db.prepare("INSERT OR IGNORE INTO companies (tin, first_at) VALUES ('200712872', 1)").run()
    const g = partiesGap().companies.find((c) => c.tin === '200712872')
    expect(g).toMatchObject({ inOrders: 5, missing: 5 })
  })

  test('a name that has ONE sure STIR in another case is settled everywhere with no request; two different STIRs settle nothing', () => {
    const f = P('plaintiff', 'GAMMA STROY MCHJ').fold
    saveCase('4-1001-2900/1', 'economic', [P('plaintiff', 'GAMMA STROY MCHJ', { tin: '300000009', tinSrc: 'case', conf: 'given' })], 'done')
    expect(sureStirOfFold(f)).toEqual({ tin: '300000009', orgName: '' })
    saveCase('4-1001-2900/2', 'economic', [P('plaintiff', 'GAMMA STROY MCHJ', { tin: '300000010', tinSrc: 'case', conf: 'given' })], 'done')
    expect(sureStirOfFold(f)).toBeNull()
    expect(sureStirOfFold('nobody')).toBeNull()
    // a weak match is no proof
    saveCase('4-1001-2900/3', 'economic', [P('plaintiff', 'DELTA TRADE MCHJ', { tin: '300000011', tinSrc: 'orginfo', conf: 'partial' })], 'done')
    expect(sureStirOfFold(P('plaintiff', 'DELTA TRADE MCHJ').fold)).toBeNull()
  })
})
