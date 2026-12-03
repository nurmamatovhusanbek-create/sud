import 'server-only'
import { summarizeWhy, type PartiesWhy, type PartyConf, type PartyGroup, type PartyKind } from '@/core/order-parties'
import { getDb } from '../db'

/**
 * WHY parties have no confirmed STIR: a count over what the database already holds (`order_parties`, `party_names`). It asks no site and changes nothing. Everything is
 * aggregated in SQL (one row per kind/confidence, then one row per DISTINCT unconfirmed name): the table is never read whole into memory.
 */
export function partiesWhy(now: number = Date.now()): PartiesWhy {
  const db = getDb()
  const total = { parties: 0, strong: 0, weak: { partial: 0, brand: 0, liquidated: 0 }, notLooked: { person: 0, other: 0 } }
  for (const r of db.prepare("SELECT kind, conf, (tin <> '') has, COUNT(*) n FROM order_parties GROUP BY kind, conf, has").all()) {
    const n = Number(r.n)
    const conf = String(r.conf)
    total.parties += n
    if (Number(r.has) === 1) {
      if (conf === 'partial' || conf === 'brand' || conf === 'liquidated') total.weak[conf] += n
      else total.strong += n
    } else if (String(r.kind) === 'person') total.notLooked.person += n
    else if (conf !== 'ambiguous' && conf !== 'none') total.notLooked.other += n
  }
  // one row per distinct unconfirmed company name; `elsewhere` = how many different confirmed STIRs the same name has in other rows (the index on `fold` answers it)
  const groups: PartyGroup[] = db
    .prepare(
      `SELECT p.fold, MIN(p.name) name, p.kind, p.conf, COUNT(*) parties, COUNT(DISTINCT p.case_number) cases,
              COALESCE(MAX(n.candidates), '') candidates, COALESCE(MAX(n.at), 0) asked_at,
              (SELECT COUNT(DISTINCT o.tin) FROM order_parties o WHERE o.fold = p.fold AND o.tin <> '' AND o.conf IN ('given', 'known', 'exact')) elsewhere
       FROM order_parties p LEFT JOIN party_names n ON n.fold = p.fold
       WHERE p.tin = '' AND p.conf IN ('ambiguous', 'none') AND p.kind <> 'person'
       GROUP BY p.fold, p.kind, p.conf`,
    )
    .all()
    .map((r) => ({
      fold: String(r.fold),
      name: String(r.name),
      kind: String(r.kind) as PartyKind,
      conf: String(r.conf) as PartyConf,
      parties: Number(r.parties),
      cases: Number(r.cases),
      candidates: String(r.candidates),
      askedAt: Number(r.asked_at),
      elsewhere: Number(r.elsewhere),
    }))
  return { ...total, ...summarizeWhy(groups, now) }
}
