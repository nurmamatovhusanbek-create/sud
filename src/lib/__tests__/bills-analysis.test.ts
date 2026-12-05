/**
 * The bills analysis (lib/bills-analysis): months, the age of the overdue bills, courts, kinds of payment and payers, over a hand-made set of bills.
 */
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mock } from 'bun:test'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bills-analysis-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
const dbm = await import('../db')
const { analyseBills } = await import('../bills-analysis')

const TIN = '207324986'
const NOW = Date.parse('2026-12-01T00:00:00Z')
const DAY = 86_400_000
let n = 0
function bill(o: { status: string; ago: number; amount: number; paid?: number; balance?: number; overdue?: number | null; court?: string; cat?: string; payer?: string; payerTin?: string; yymm: number; tin?: string }) {
  dbm.getDb().prepare('INSERT INTO bills (tin, number, pass, status, issued, amount, paid, balance, overdue, cat, court, payer, payer_tin, yymm) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    o.tin ?? TIN, `10000000${String(++n).padStart(4, '0')}`, o.status, NOW - o.ago * DAY, o.amount, o.paid ?? 0, o.balance ?? 0, o.overdue ?? null, o.cat ?? 'Davlat boji', o.court ?? 'Toshkent sudi', o.payer ?? 'A MCHJ', o.payerTin ?? '200000001', o.yymm,
  )
}

beforeEach(() => {
  dbm.closeDb()
  for (const f of fs.readdirSync(DIR)) fs.rmSync(path.join(DIR, f), { force: true })
  n = 0
})
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

describe('analyseBills', () => {
  test('months are summed per issue month, oldest first, and only this company\'s bills count', () => {
    bill({ status: 'PAID', ago: 50, amount: 100, paid: 100, yymm: 2610 })
    bill({ status: 'PAID', ago: 45, amount: 200, paid: 150, yymm: 2610 })
    bill({ status: 'PAID', ago: 10, amount: 50, paid: 50, yymm: 2611 })
    bill({ status: 'PAID', ago: 5, amount: 999, paid: 999, yymm: 2611, tin: '111111111' })
    bill({ status: 'PAID', ago: 5, amount: 7, paid: 7, yymm: -1 }) // no month known: left out of the trend
    const a = analyseBills(TIN, NOW)
    expect(a.months).toEqual([{ yymm: 2610, count: 2, amount: 300, paid: 250 }, { yymm: 2611, count: 1, amount: 50, paid: 50 }])
  })

  test('overdue bills are aged from their issue date into five bands, with the sum still owed (overdue, else balance)', () => {
    bill({ status: 'OVERDUE', ago: 5, amount: 100, overdue: 40, yymm: 2611 })
    bill({ status: 'OVERDUE', ago: 30, amount: 100, balance: 60, overdue: null, yymm: 2610 }) // exactly 30 days: still the first band
    bill({ status: 'OVERDUE', ago: 31, amount: 100, overdue: 10, yymm: 2610 })
    bill({ status: 'OVERDUE', ago: 200, amount: 100, overdue: 5, yymm: 2605 })
    bill({ status: 'OVERDUE', ago: 400, amount: 100, overdue: 1, yymm: 2511 })
    bill({ status: 'PAID', ago: 400, amount: 100, paid: 100, yymm: 2511 }) // paid: not aged
    const a = analyseBills(TIN, NOW)
    expect(a.aging.map((b) => [b.label, b.count, b.owed])).toEqual([['0–30 kun', 2, 100], ['31–90 kun', 1, 10], ['91–180 kun', 0, 0], ['181–365 kun', 1, 5], ['1 yildan koʻp', 1, 1]])
  })

  test('courts and kinds of payment come dearest first; payers by what they still owe, a payer with no STIR is grouped by name', () => {
    bill({ status: 'PAID', ago: 3, amount: 500, paid: 500, court: 'Samarqand sudi', cat: 'Pochta', yymm: 2611, payer: 'B MCHJ', payerTin: '200000002' })
    bill({ status: 'PAID', ago: 3, amount: 100, paid: 100, court: 'Toshkent sudi', yymm: 2611 })
    bill({ status: 'OVERDUE', ago: 3, amount: 100, overdue: 70, court: 'Toshkent sudi', yymm: 2611 })
    bill({ status: 'OVERDUE', ago: 3, amount: 10, overdue: 5, yymm: 2611, payer: 'Fuqaro Karim', payerTin: '' })
    bill({ status: 'OVERDUE', ago: 3, amount: 10, overdue: 4, yymm: 2611, payer: 'Fuqaro Karim', payerTin: '' })
    bill({ status: 'OVERDUE', ago: 3, amount: 10, overdue: 3, yymm: 2611, payer: 'Fuqaro Salim', payerTin: '' })
    const a = analyseBills(TIN, NOW)
    expect(a.courts[0]).toMatchObject({ court: 'Samarqand sudi', amount: 500 })
    expect(a.categories[0]).toMatchObject({ cat: 'Pochta', amount: 500 })
    expect(a.payers.map((p) => [p.payer, p.owed, p.overdue])).toEqual([['A MCHJ', 70, 1], ['Fuqaro Karim', 9, 2], ['Fuqaro Salim', 3, 1], ['B MCHJ', 0, 0]])
  })

  test('a company with no bills has an empty analysis', () => {
    const a = analyseBills(TIN, NOW)
    expect(a).toEqual({ months: [], aging: a.aging, courts: [], categories: [], payers: [] })
    expect(a.aging.every((b) => b.count === 0 && b.owed === 0)).toBe(true)
  })
})
