import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ResolvedParty } from '@/core/order-parties'
import { partyLine, type PartyView } from '@/core/order-parties'
import { searchLibrary, type StoredOrder } from '@/core/public-orders'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'party-store-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
const dbm = await import('../../db')
const store = await import('../party-store')
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

const P = (role: ResolvedParty['role'], name: string, fold: string, o: Partial<ResolvedParty> = {}): ResolvedParty => ({ role, name, fold, idx: 0, tin: '', kind: 'company', tinSrc: '', conf: '', orgName: '', ...o })

describe('the parties of a case in the database', () => {
  test('saved with the case, read back for a page, replaced when the case is read again', () => {
    store.saveCase('4-1001-2600/1', 'economic', [P('plaintiff', '«АНОР БАНК» АЖ', 'anor bank', { tin: '207275139', tinSrc: 'orginfo', conf: 'exact' }), P('defendant', 'KARIMOV A.', 'karimov a', { idx: 0, kind: 'person' })], 'done')
    store.saveCase('4-1001-2600/2', 'economic', [P('defendant', 'ULTRA MAX MCHJ', 'ultra maks', { conf: 'none' })], 'done')
    const m = store.partiesOfCases(['4-1001-2600/1', '4-1001-2600/2', '4-1001-2600/3'])
    expect(m.get('4-1001-2600/1')!.map((p) => [p.role, p.name, p.tin])).toEqual([['plaintiff', '«АНОР БАНК» АЖ', '207275139'], ['defendant', 'KARIMOV A.', '']])
    expect(m.has('4-1001-2600/3')).toBe(false)
    store.saveCase('4-1001-2600/1', 'economic', [P('plaintiff', 'ANOR BANK AJ', 'anor bank', { tin: '207275139' })], 'done')
    expect(store.partiesOfCases(['4-1001-2600/1']).get('4-1001-2600/1')).toHaveLength(1)
    expect(store.caseState('4-1001-2600/1')).toMatchObject({ state: 'done' })
    expect(store.caseState('9-9999-9999/9')).toBeNull()
  })

  test('a case is found by a STIR (exactly) or by the words of a name in either script and without the legal form', () => {
    store.saveCase('2-1002-2606/5', 'civil', [P('plaintiff', '«ИПОТЕКА БАНК» АЖ', 'ipoteka bank', { tin: '202858483' })], 'done')
    expect([...store.casesOfParty('202858483')]).toEqual(['2-1002-2606/5'])
    expect([...store.casesOfParty('202858484')]).toEqual([])
    expect([...store.casesOfParty('Ипотека банк')]).toEqual(['2-1002-2606/5'])
    expect([...store.casesOfParty('ipoteka')]).toEqual(['2-1002-2606/5'])
    expect([...store.casesOfParty('ip')]).toEqual([]) // too short to mean anything
    expect([...store.casesOfParty('100%_')]).toEqual([]) // LIKE wildcards are plain characters
  })

  test('the orginfo answer is remembered by folded name', () => {
    store.writeName('ultra maks', { name: 'ULTRA MAX MCHJ', tin: '300000001', conf: 'exact', orgName: 'ULTRA MAX MCHJ', candidates: '', at: 5 })
    expect(store.readName('ultra maks')).toMatchObject({ tin: '300000001', conf: 'exact', at: 5 })
    expect(store.readName('nobody')).toBeNull()
  })

  test('the counts', () => {
    store.saveCase('4-1001-2600/9', 'economic', [], 'absent', 'x')
    store.saveCase('4-1001-2600/8', 'economic', [], 'error', 'y')
    const s = store.partiesStats()
    expect(s).toMatchObject({ absent: 1, failed: 1 })
    expect(s.cases).toBeGreaterThanOrEqual(3)
    expect(s.withTin).toBeGreaterThanOrEqual(2)
    expect(s.unconfirmed).toBeGreaterThanOrEqual(1)
  })
})

describe('the party in the Qarorlar list', () => {
  const ord = (id: string, caseNumber: string): StoredOrder => ({ id, caseNumber, instance: 'FIRST', result: '', court: 'Sud', judge: 'J', category: 'C', pdfId: `${id}0000000-0000-4000-8000-000000000000`, pdfName: '', pdfSize: 1, courtType: 'ECONOMIC' })
  test('a name or STIR typed in the box finds the orders of the party\'s cases, like a case number does', () => {
    const orders = [ord('a', '4-1001-2600/1'), ord('b', '4-1001-2600/2'), ord('c', '4-1001-2600/3')]
    const r = searchLibrary(orders, new Map(), new Map(), { q: 'anor bank', status: 'all', partyCases: new Set(['4-1001-2600/2']), offset: 0, limit: 25 })
    expect(r.items.map((i) => i.id)).toEqual(['b'])
    const none = searchLibrary(orders, new Map(), new Map(), { q: 'anor bank', status: 'all', offset: 0, limit: 25 })
    expect(none.items).toEqual([])
  })
  test('the line: roles, the STIR when there is one, «?» when it could not be chosen, a person without either', () => {
    const v = (role: PartyView['role'], name: string, o: Partial<PartyView> = {}): PartyView => ({ role, name, kind: 'company', tin: '', conf: '', ...o })
    expect(partyLine([v('plaintiff', 'ANOR BANK AJ', { tin: '207275139', conf: 'exact' }), v('defendant', 'ULTRA MAX MCHJ', { conf: 'ambiguous' }), v('defendant', 'KARIMOV A.', { kind: 'person' })])).toBe(
      'Daʼvogar: ANOR BANK AJ (STIR 207275139) · Javobgar: ULTRA MAX MCHJ ? · Javobgar: KARIMOV A.',
    )
    expect(partyLine([v('plaintiff', 'A'), v('plaintiff', 'B'), v('defendant', 'C'), v('defendant', 'D')])).toContain('· +1')
  })
})
