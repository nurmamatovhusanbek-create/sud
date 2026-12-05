import 'server-only'
import { normalizeCaseNumber } from '@/core/public-orders'
import { SURE_SQL, type PartiesGap, type PartiesGapRow } from '@/core/order-parties'
import { knownCaseNumbers } from '../case-store'
import { getDb } from '../db'
import { uzCyrToLat } from '@/core/translit'
import { companyNameOf } from '../db-buckets'
import { partyNameOfTin } from './party-store'
import { knownTins } from '../watch-store'

/**
 * How many cases the ORDERS show for each scraped company that the company's own lists, found cases and bills do not: the court lists are capped (100 / 200 rows) and the
 * bills name only the cases a company PAYS for, so a case where it is the defendant can be in neither. A party of an order whose STIR is the company's is that company's
 * case. Only a CONFIRMED STIR counts (the court gave it, `known` = one of our companies, or the exact name on orginfo); a PARTIAL name match is counted apart. A count only.
 */
export function partiesGap(): PartiesGap {
  const db = getDb()
  const looked = Number(db.prepare("SELECT COUNT(*) n FROM order_party_cases WHERE state = 'done'").get()?.n ?? 0)
  const companies: PartiesGapRow[] = []
  for (const tin of knownTins()) {
    const rows = db
      .prepare(
        `SELECT p.case_number, c.court, MAX(CASE WHEN p.conf IN (${SURE_SQL}) THEN 1 ELSE 0 END) sure
         FROM order_parties p JOIN order_party_cases c ON c.case_number = p.case_number WHERE p.tin = ? GROUP BY p.case_number, c.court`,
      )
      .all(tin)
    if (!rows.length) continue
    const have = new Set<string>()
    for (const n of knownCaseNumbers(tin)) have.add(normalizeCaseNumber(n))
    for (const r of db.prepare("SELECT case_number FROM bills WHERE tin = ? AND case_number IS NOT NULL AND case_number != ''").all(tin)) have.add(normalizeCaseNumber(String(r.case_number)))
    // a company the app has no bills for has no name in its own tables: the orders know it (orginfo's registered name, else the court's spelling); shown in Latin like the rest of the app
    const raw = companyNameOf(tin) ?? partyNameOfTin(tin) ?? ''
    const row: PartiesGapRow = { tin, name: raw ? uzCyrToLat(raw) : '', inOrders: 0, known: 0, missing: 0, missingByCourt: {}, partialMissing: 0, unread: have.size === 0 }
    for (const r of rows) {
      const isKnown = have.has(normalizeCaseNumber(String(r.case_number)))
      if (Number(r.sure) !== 1) {
        if (!isKnown) row.partialMissing++
        continue
      }
      row.inOrders++
      if (isKnown) row.known++
      else {
        row.missing++
        const court = String(r.court)
        row.missingByCourt[court] = (row.missingByCourt[court] ?? 0) + 1
      }
    }
    if (row.inOrders || row.partialMissing) companies.push(row)
  }
  companies.sort((a, b) => b.missing - a.missing || a.tin.localeCompare(b.tin))
  return { looked, companies }
}
