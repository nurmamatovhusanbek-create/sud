import { describe, expect, test } from 'bun:test'
import { summarizeParty, type PartyHistoryRow } from '../party-history'
import type { StoredOrder } from '../public-orders'

const order = (caseNumber: string, o: Partial<StoredOrder> = {}): StoredOrder => ({ id: `${caseNumber}-${o.instance ?? 'FIRST'}`, caseNumber, instance: 'FIRST', result: '', court: 'A sudi', judge: '', category: '', pdfId: '', pdfName: '', pdfSize: 0, courtType: 'ECONOMIC', ...o })
const row = (caseNumber: string, role: PartyHistoryRow['role'], sure = true): PartyHistoryRow => ({ caseNumber, role, sure })

describe('what the orders say about one company', () => {
  test('cases per role, the standing order of each case, and the busiest courts and judges', () => {
    const rows = [row('c1', 'defendant'), row('c2', 'defendant'), row('c3', 'defendant'), row('c4', 'plaintiff')]
    const orders = [
      order('c1', { result: 'REFUSED', court: 'A sudi', judge: 'Karimov' }),
      order('c2', { result: 'FULFILLED', court: 'A sudi', judge: 'Karimov' }),
      order('c3', { result: 'REFUSED', court: 'B sudi', judge: 'Aliyev' }),
      order('c4', { result: 'FULFILLED', court: 'B sudi', judge: 'Aliyev' }),
    ]
    const h = summarizeParty(rows, orders)
    expect(h.cases).toBe(4)
    expect(h.roles.map((r) => [r.role, r.cases])).toEqual([['defendant', 3], ['plaintiff', 1]]) // the defendant first
    expect(h.roles[0]!.results).toEqual([{ result: 'REFUSED', n: 2 }, { result: 'FULFILLED', n: 1 }])
    expect(h.courts).toEqual([{ name: 'A sudi', n: 2 }, { name: 'B sudi', n: 2 }])
    expect(h.judges.map((j) => j.name)).toEqual(['Aliyev', 'Karimov'])
  })

  test('a case counts once, with the order of its LATEST instance', () => {
    const h = summarizeParty([row('c1', 'defendant')], [order('c1', { instance: 'FIRST', result: 'REFUSED' }), order('c1', { instance: 'APPEAL', result: 'FULFILLED' }), order('c1', { instance: 'FIRST', result: 'RETURNED' })])
    expect(h.cases).toBe(1)
    expect(h.roles[0]!.results).toEqual([{ result: 'FULFILLED', n: 1 }])
  })

  test('a weaker name match is counted apart and is in no figure; a company on both sides of one case counts in each role', () => {
    const h = summarizeParty([row('c1', 'defendant', false), row('c2', 'plaintiff'), row('c2', 'defendant')], [order('c1', { result: 'REFUSED' }), order('c2', { result: 'FULFILLED' })])
    expect(h.cases).toBe(1)
    expect(h.weak).toBe(1)
    expect(h.roles.map((r) => [r.role, r.cases])).toEqual([['defendant', 1], ['plaintiff', 1]])
    expect(h.courts).toEqual([{ name: 'A sudi', n: 1 }]) // c1 (weak) is not in the courts
  })

  test('a case whose order is not stored has no result; nothing at all is an empty history', () => {
    expect(summarizeParty([row('c1', 'third')], []).roles[0]!.results).toEqual([{ result: '', n: 1 }])
    expect(summarizeParty([], [])).toEqual({ cases: 0, weak: 0, roles: [], courts: [], judges: [] })
  })
})
