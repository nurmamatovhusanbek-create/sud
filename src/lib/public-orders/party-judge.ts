import 'server-only'
import { sameNameGroup, searchTerms, type PartyConf, type PartyKind, type Unresolved } from '@/core/order-parties'
import { getDb } from '../db'

/**
 * THE PERSON AS JUDGE: the companies the automatic matching could not settle (orginfo knew no such name, or several fitted) are listed with how many parties and cases wait on each, the most
 * frequent first. The person types the STIR (from orginfo or anywhere), the app asks orginfo for THAT company, shows it, and only after the person confirms is the STIR signed, with
 * conf `manual` (a sure one), on every party that bears the same name; the name is remembered, so new cases with it are settled with no search. One decision settles every case of the name.
 */

export type { Unresolved }

const LIKE = (q: string): string => `%${q.replace(/[\\%_]/g, '\\$&')}%`

/** one page of the unresolved company names, the most frequent first; `q` filters by a part of the folded name or the court's spelling */
export function listUnresolved(o: { q?: string; offset?: number; limit?: number }): { total: number; rows: Unresolved[] } {
  const db = getDb()
  const q = (o.q ?? '').trim().toLowerCase()
  const where = `p.tin = '' AND p.conf IN ('ambiguous', 'none') AND p.kind <> 'person'${q ? " AND (p.fold LIKE ? ESCAPE '\\' OR lower(p.name) LIKE ? ESCAPE '\\')" : ''}`
  const args = q ? [LIKE(q), LIKE(q)] : []
  const total = Number(db.prepare(`SELECT COUNT(*) n FROM (SELECT 1 FROM order_parties p WHERE ${where} GROUP BY p.fold)`).get(...args)?.n ?? 0)
  const limit = Math.min(100, Math.max(1, Math.round(o.limit ?? 20)))
  const offset = Math.max(0, Math.round(o.offset ?? 0))
  const rows = db
    .prepare(
      `SELECT p.fold, MIN(p.name) name, MIN(p.kind) kind, MIN(p.conf) conf, COUNT(*) parties, COUNT(DISTINCT p.case_number) cases, COALESCE(MAX(n.candidates), '') candidates
       FROM order_parties p LEFT JOIN party_names n ON n.fold = p.fold WHERE ${where} GROUP BY p.fold ORDER BY parties DESC, p.fold LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset)
    .map((r) => ({
      fold: String(r.fold),
      name: String(r.name),
      kind: String(r.kind) as PartyKind,
      conf: String(r.conf) as PartyConf,
      parties: Number(r.parties),
      cases: Number(r.cases),
      candidates: String(r.candidates).split('\n').filter((l) => l.trim()).slice(0, 5),
      queries: searchTerms(String(r.name)),
      sameName: String(r.conf) === 'ambiguous' && sameNameGroup(String(r.name), String(r.candidates).split('\n')),
    }))
  return { total, rows }
}

/** how many parties and cases a name would settle (what is shown before the person confirms) */
export function countForFold(fold: string): { parties: number; cases: number } {
  const r = getDb().prepare("SELECT COUNT(*) p, COUNT(DISTINCT case_number) c FROM order_parties WHERE fold = ? AND tin = '' AND kind <> 'person'").get(fold)
  return { parties: Number(r?.p ?? 0), cases: Number(r?.c ?? 0) }
}

/**
 * Sign `tin` on every party with this name that has no STIR yet (whatever case it is in), and remember the name for the cases that come later. Companies that already have a STIR are not
 * touched. Returns how many parties and cases were settled; 0 when the name has nothing waiting.
 */
export function applyJudgement(fold: string, tin: string, orgName: string, name: string, now: number = Date.now()): { parties: number; cases: number } {
  const db = getDb()
  const todo = countForFold(fold)
  if (todo.parties === 0) return todo
  db.transaction(() => {
    db.prepare("UPDATE order_parties SET tin = ?, tin_src = 'orginfo', conf = 'manual', org_name = ? WHERE fold = ? AND tin = '' AND kind <> 'person'").run(tin, orgName.slice(0, 300), fold)
    db.prepare('INSERT OR REPLACE INTO party_names (fold, name, tin, conf, org_name, candidates, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(fold, name.slice(0, 300), tin, 'manual', orgName.slice(0, 300), '', now)
  })
  return todo
}

/** the court's most frequent spelling of a name key (for the name remembered with the answer) */
export function nameOfFold(fold: string): string {
  const r = getDb().prepare('SELECT name, COUNT(*) n FROM order_parties WHERE fold = ? GROUP BY name ORDER BY n DESC LIMIT 1').get(fold)
  return r ? String(r.name) : fold
}
