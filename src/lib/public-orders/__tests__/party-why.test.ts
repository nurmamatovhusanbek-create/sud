import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ResolvedParty } from '@/core/order-parties'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'party-why-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
process.env.CASE_STORE_DIR = DIR
const dbm = await import('../../db')
const { saveCase, writeName } = await import('../party-store')
const { partiesWhy } = await import('../party-why')
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

const P = (role: ResolvedParty['role'], name: string, o: Partial<ResolvedParty> = {}): ResolvedParty => ({ role, name, fold: name.toLowerCase(), idx: 0, tin: '', kind: 'company', tinSrc: '', conf: '', orgName: '', ...o })
const DAY = 86_400_000

describe('why parties have no confirmed STIR', () => {
  test('divides every party, sorts the unconfirmed companies by reason, and never counts a person', () => {
    const now = 50 * DAY
    const alfa = 'ALFA STROY MCHJ'
    // the same name is unconfirmed in three cases and confirmed (the court gave its STIR) in a fourth: «elsewhere»
    saveCase('4-1001-2600/1', 'economic', [P('plaintiff', alfa, { idx: 0 })], 'done')
    saveCase('4-1001-2600/2', 'economic', [P('plaintiff', alfa, { conf: 'none' })], 'done')
    saveCase('4-1001-2600/3', 'economic', [P('defendant', alfa, { conf: 'none' })], 'done')
    saveCase('4-1001-2600/4', 'economic', [P('defendant', alfa, { tin: '207275139', tinSrc: 'case', conf: 'given' })], 'done')
    // two candidates, never settled; asked 20 days ago
    const beta = 'BETA GRUPP MCHJ'
    writeName(beta.toLowerCase(), { name: beta, tin: '', conf: 'ambiguous', orgName: '', candidates: '300000001 BETA GRUPP MCHJ\n300000002 BETA GRUPP PLUS MCHJ', at: now - 20 * DAY })
    saveCase('2-1002-2600/5', 'civil', [P('defendant', beta, { conf: 'ambiguous' }), P('third', 'Karimov Anvar Olimovich', { kind: 'person', idx: 1 })], 'done')
    // an unknown name with a legal form; a state body orginfo does not know; weak matches; a company never sent to orginfo
    saveCase('4-1001-2600/6', 'economic', [P('plaintiff', 'GAMMA PLYUS MCHJ', { conf: 'none' }), P('defendant', 'Soliq inspeksiyasi', { kind: 'other', conf: 'none', idx: 1 })], 'done')
    saveCase('4-1001-2600/7', 'economic', [P('plaintiff', 'DELTA MCHJ', { tin: '300000003', tinSrc: 'orginfo', conf: 'partial' }), P('defendant', 'EPS BANK', { tin: '300000004', tinSrc: 'orginfo', conf: 'brand', idx: 1 }), P('third', 'ZETA MCHJ', { tin: '300000005', tinSrc: 'orginfo', conf: 'liquidated', idx: 2 })], 'done')
    saveCase('4-1001-2600/8', 'economic', [P('plaintiff', 'ETA KOMPANIYA', { kind: 'other', conf: '' })], 'done')

    const w = partiesWhy(now)
    expect(w.parties).toBe(12)
    expect(w.strong).toBe(1) // the court's own STIR
    expect(w.weak).toEqual({ partial: 1, brand: 1, liquidated: 1 })
    expect(w.notLooked).toEqual({ person: 1, other: 2 }) // a person, and the party never sent to orginfo (the first alfa row, conf '')
    expect(w.unconfirmed).toEqual({ parties: 5, names: 4 }) // alfa x2 + beta + gamma + the state body
    // the first alfa row has conf '' and is not «unconfirmed» (never looked up): only the two 'none' rows are
    const by = Object.fromEntries(w.reasons.map((r) => [r.key, r]))
    expect(by.elsewhere).toEqual({ key: 'elsewhere', parties: 2, names: 1 })
    expect(by.ambiguous2).toEqual({ key: 'ambiguous2', parties: 1, names: 1 })
    expect(by.noMatch).toEqual({ key: 'noMatch', parties: 1, names: 1 })
    expect(by.other).toEqual({ key: 'other', parties: 1, names: 1 })
    expect(w.reasons.reduce((t, r) => t + r.parties, 0)).toBe(w.unconfirmed.parties)
    // beta was asked 20 days ago: the next run asks it again; the others have no answer recorded (never asked there)
    expect(w.reask).toEqual({ parties: 1, names: 1 })
    expect(w.top[0]).toMatchObject({ name: alfa, parties: 2, cases: 2, why: 'elsewhere' })
    expect(w.top.find((t) => t.name === beta)?.candidates).toEqual(['300000001 BETA GRUPP MCHJ', '300000002 BETA GRUPP PLUS MCHJ'])
    // the whole breakdown accounts for every party
    expect(w.strong + w.weak.partial + w.weak.brand + w.weak.liquidated + w.notLooked.person + w.notLooked.other + w.unconfirmed.parties).toBe(w.parties)
  })

  test('an empty database says zero everywhere', () => {
    const db = dbm.getDb()
    db.exec('DELETE FROM order_parties; DELETE FROM party_names; DELETE FROM order_party_cases;')
    const w = partiesWhy()
    expect(w).toMatchObject({ parties: 0, strong: 0, unconfirmed: { parties: 0, names: 0 }, reasons: [], top: [] })
  })
})
