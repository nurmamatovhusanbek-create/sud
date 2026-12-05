import 'server-only'
import { getDb } from './db'
import { companyNameOf } from './db-buckets'
import type { CompanyGaps } from './data-gaps-type'

export type { CompanyGaps } from './data-gaps-type'

/**
 * WHAT IS MISSING, per company, from what the database already holds (no site is asked, nothing is started): stale or never refreshed, a bills load that stopped half
 * way, bills that name no case, cases whose parties were never looked at, parties that are companies without a STIR. Every figure is a question the person can act on
 * with a button that already exists (refresh, load bills, the Tomonlar job).
 */
export function dataGaps(): CompanyGaps[] {
  const db = getDb()
  const companies = db.prepare('SELECT tin, refreshed_at FROM companies ORDER BY tin').all()
  if (!companies.length) return []
  const OURS = `WITH ours(tin, cn) AS (
    SELECT tin, UPPER(REPLACE(case_number, ' ', '')) FROM bills WHERE case_number IS NOT NULL AND case_number <> ''
    UNION
    SELECT tin, UPPER(REPLACE(num, ' ', '')) FROM found_cases
  )`
  const cases = new Map<string, { cases: number; notLooked: number }>()
  for (const r of db
    .prepare(
      `${OURS}
       SELECT o.tin AS tin, COUNT(DISTINCT o.cn) AS cases, COUNT(DISTINCT CASE WHEN pc.cn IS NULL THEN o.cn END) AS not_looked
         FROM ours o LEFT JOIN (SELECT DISTINCT UPPER(REPLACE(case_number, ' ', '')) AS cn FROM order_party_cases) pc ON pc.cn = o.cn
        GROUP BY o.tin`,
    )
    .all()) cases.set(String(r.tin), { cases: Number(r.cases), notLooked: Number(r.not_looked) })
  const noStir = new Map<string, number>()
  for (const r of db
    .prepare(
      `${OURS}
       SELECT o.tin AS tin, COUNT(*) AS n
         FROM order_parties p JOIN ours o ON o.cn = UPPER(REPLACE(p.case_number, ' ', ''))
        WHERE p.kind = 'company' AND p.tin = '' GROUP BY o.tin`,
    )
    .all()) noStir.set(String(r.tin), Number(r.n))
  const bills = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(case_number IS NULL OR case_number = ''), 0) AS no_case FROM bills WHERE tin = ?")
  const load = db.prepare('SELECT complete FROM bill_loads WHERE tin = ?')
  const out = companies.map((c): CompanyGaps => {
    const tin = String(c.tin)
    const b = bills.get(tin)
    const l = load.get(tin)
    const k = cases.get(tin)
    return {
      tin,
      name: companyNameOf(tin) ?? '',
      refreshedAt: Number(c.refreshed_at),
      bills: Number(b?.n ?? 0),
      billsComplete: !!l && Number(l.complete) === 1,
      billsWithoutCase: Number(b?.no_case ?? 0),
      cases: k?.cases ?? 0,
      casesNotLookedAt: k?.notLooked ?? 0,
      partiesWithoutStir: noStir.get(tin) ?? 0,
    }
  })
  return out
}

/** how much there is to do about a company: the bigger, the earlier in the list (a never-refreshed company and a half-loaded one weigh most) */
export function gapScore(g: CompanyGaps, now = Date.now()): number {
  const stale = g.refreshedAt === 0 ? 3 : now - g.refreshedAt > 30 * 86_400_000 ? 1 : 0
  return stale + (g.bills > 0 && !g.billsComplete ? 2 : 0) + (g.casesNotLookedAt > 0 ? 1 : 0) + (g.partiesWithoutStir > 0 ? 1 : 0) + (g.billsWithoutCase > 0 ? 1 : 0)
}
