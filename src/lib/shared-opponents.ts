import 'server-only'
import { getDb } from './db'
import { SURE_SQL } from '@/core/order-parties'

/**
 * SHARED OPPONENTS: companies (a confirmed STIR) that stand on the other side of the cases of SEVERAL of our companies, or that turn up again and again against one.
 * «Our companies» are the ones in the `companies` table; their cases are the cases their bills name and the cases found by number from those bills; the
 * parties of each case are what the parties job stored (`order_parties`). Local database only: no site is asked; the answer is a few SQL passes.
 */

export type { SharedOpponent } from './shared-opponents-type'
import type { SharedOpponent } from './shared-opponents-type'

const LIMIT_DEFAULT = 40

const OURS = `
  WITH ours(tin, cn) AS (
    SELECT tin, UPPER(REPLACE(case_number, ' ', '')) FROM bills WHERE case_number IS NOT NULL AND case_number <> ''
    UNION
    SELECT tin, UPPER(REPLACE(num, ' ', '')) FROM found_cases
  ), theirs AS (
    SELECT p.tin AS tin, p.name AS name, p.role AS role, UPPER(REPLACE(p.case_number, ' ', '')) AS cn
      FROM order_parties p
     WHERE p.tin <> '' AND p.conf IN (${SURE_SQL}) AND p.role IN ('plaintiff', 'defendant') AND p.tin NOT IN (SELECT tin FROM companies)
  )`

/** opponents met by at least `minCompanies` of our companies (2 = «shared»; 1 = every opponent that has several cases), the busiest first */
export function sharedOpponents(minCompanies = 2, limit = LIMIT_DEFAULT): SharedOpponent[] {
  const db = getDb()
  const min = Math.max(1, Math.floor(minCompanies))
  const top = db
    .prepare(
      `${OURS}
       SELECT t.tin AS tin, MAX(t.name) AS name, COUNT(DISTINCT t.cn) AS cases, COUNT(DISTINCT CASE WHEN t.role = 'plaintiff' THEN t.cn END) AS plaintiff,
              COUNT(DISTINCT CASE WHEN t.role = 'defendant' THEN t.cn END) AS defendant, COUNT(DISTINCT o.tin) AS companies
         FROM theirs t JOIN ours o ON o.cn = t.cn
        GROUP BY t.tin HAVING companies >= ? AND (companies >= 2 OR cases >= 2)
        ORDER BY companies DESC, cases DESC, t.tin LIMIT ?`,
    )
    .all(min, Math.min(200, Math.max(1, limit)))
  if (!top.length) return []
  const each = db.prepare(
    `${OURS}
     SELECT o.tin AS ours, COUNT(DISTINCT t.cn) AS cases FROM theirs t JOIN ours o ON o.cn = t.cn WHERE t.tin = ? GROUP BY o.tin ORDER BY cases DESC, o.tin`,
  )
  const names = new Map<string, string>()
  const nameOf = (tin: string): string => {
    let n = names.get(tin)
    if (n === undefined) {
      const r = db.prepare("SELECT payer, COUNT(*) n FROM bills WHERE tin = ? AND payer_tin = ? AND payer <> '' GROUP BY payer ORDER BY n DESC, payer LIMIT 1").get(tin, tin)
      n = r ? String(r.payer).trim() : ''
      names.set(tin, n)
    }
    return n
  }
  return top.map((r) => ({
    tin: String(r.tin),
    name: String(r.name),
    cases: Number(r.cases),
    plaintiff: Number(r.plaintiff),
    defendant: Number(r.defendant),
    companies: each.all(String(r.tin)).map((c) => ({ tin: String(c.ours), name: nameOf(String(c.ours)), cases: Number(c.cases) })),
  }))
}
