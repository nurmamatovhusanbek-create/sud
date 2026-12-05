import 'server-only'
import { getDb } from './db'

/**
 * What a company's STORED bills say beyond the totals: month by month (how much was issued and paid), how old its overdue bills are, which courts and kinds of
 * payment cost the most, and who the payers are (with what each of them still owes). One SQL pass per question over the `bills` table (no site is asked).
 * Money is in tiyins, as stored. `now` is a parameter so the ageing is tested without a clock.
 */

export type { BillsAnalysis } from './bills-analysis-type'
import type { BillsAnalysis } from './bills-analysis-type'

const MONTHS = 24
const TOP = 8
const DAY = 86_400_000
const BUCKETS: Array<[string, number]> = [['0–30 kun', 0], ['31–90 kun', 31], ['91–180 kun', 91], ['181–365 kun', 181], ['1 yildan koʻp', 366]]

const owedExpr = "CASE WHEN status = 'OVERDUE' THEN COALESCE(overdue, balance, 0) ELSE 0 END"

export function analyseBills(tin: string, now = Date.now()): BillsAnalysis {
  const db = getDb()
  const months = db
    .prepare(`SELECT yymm, COUNT(*) n, COALESCE(SUM(amount), 0) a, COALESCE(SUM(paid), 0) p FROM bills WHERE tin = ? AND yymm >= 0 GROUP BY yymm ORDER BY yymm DESC LIMIT ?`)
    .all(tin, MONTHS)
    .map((r) => ({ yymm: Number(r.yymm), count: Number(r.n), amount: Number(r.a), paid: Number(r.p) }))
    .reverse()

  const aging = BUCKETS.map(([label, fromDays]) => ({ label, fromDays, count: 0, owed: 0 }))
  for (const r of db.prepare(`SELECT issued, COALESCE(overdue, balance, 0) AS owed FROM bills WHERE tin = ? AND status = 'OVERDUE' AND issued IS NOT NULL`).all(tin)) {
    const days = Math.max(0, Math.floor((now - Number(r.issued)) / DAY))
    let b = aging[0]!
    for (const x of aging) if (days >= x.fromDays) b = x
    b.count++
    b.owed += Number(r.owed)
  }

  const courts = db
    .prepare(`SELECT court, COUNT(*) n, COALESCE(SUM(amount), 0) a FROM bills WHERE tin = ? AND court <> '' GROUP BY court ORDER BY a DESC, n DESC, court LIMIT ?`)
    .all(tin, TOP)
    .map((r) => ({ court: String(r.court), count: Number(r.n), amount: Number(r.a) }))
  const categories = db
    .prepare(`SELECT cat, COUNT(*) n, COALESCE(SUM(amount), 0) a FROM bills WHERE tin = ? AND cat <> '' GROUP BY cat ORDER BY a DESC, n DESC, cat LIMIT ?`)
    .all(tin, TOP)
    .map((r) => ({ cat: String(r.cat), count: Number(r.n), amount: Number(r.a) }))
  const payers = db
    .prepare(
      `SELECT payer_tin, MAX(payer) AS payer, COUNT(*) n, COALESCE(SUM(amount), 0) a,
              COALESCE(SUM(${owedExpr}), 0) AS owed, COALESCE(SUM(status = 'OVERDUE'), 0) AS overdue
         FROM bills WHERE tin = ? AND (payer_tin <> '' OR payer <> '') GROUP BY payer_tin, CASE WHEN payer_tin = '' THEN payer ELSE '' END
        ORDER BY owed DESC, a DESC, payer_tin LIMIT ?`,
    )
    .all(tin, TOP)
    .map((r) => ({ payer: String(r.payer), payerTin: String(r.payer_tin), count: Number(r.n), amount: Number(r.a), owed: Number(r.owed), overdue: Number(r.overdue) }))
  return { months, aging, courts, categories, payers }
}
