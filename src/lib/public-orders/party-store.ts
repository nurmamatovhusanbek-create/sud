import 'server-only'
import { distinctiveName } from '@/core/classify'
import { isTin, sameNameGroup, SURE_SQL, type PartiesStats, type PartyConf, type PartyKind, type PartyRoleKey, type ResolvedParty, type TinSource } from '@/core/order-parties'
import { getDb } from '../db'

/**
 * The SQL side of the parties of orders (`core/order-parties`): the parties of a case, the orginfo answers by folded name, which cases were looked at. Every read is a
 * point lookup or an indexed query: nothing here reads a whole table into memory.
 */

export type CaseState = 'done' | 'absent' | 'error'

export function caseState(caseNumber: string): { state: CaseState; at: number } | null {
  const r = getDb().prepare('SELECT state, at FROM order_party_cases WHERE case_number = ?').get(caseNumber)
  return r ? { state: String(r.state) as CaseState, at: Number(r.at) } : null
}

/** the parties of a case replace what was stored; the case is marked with how it ended */
export function saveCase(caseNumber: string, court: string, parties: readonly ResolvedParty[], state: CaseState, note = '', at: number = Date.now()): void {
  const db = getDb()
  db.transaction(() => {
    db.prepare('DELETE FROM order_parties WHERE case_number = ?').run(caseNumber)
    const ins = db.prepare('INSERT INTO order_parties (case_number, role, idx, name, fold, kind, tin, tin_src, conf, org_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const p of parties) ins.run(caseNumber, p.role, p.idx, p.name.slice(0, 300), p.fold.slice(0, 300), p.kind, p.tin, p.tinSrc, p.conf, p.orgName.slice(0, 300))
    db.prepare('INSERT OR REPLACE INTO order_party_cases (case_number, court, state, at, note) VALUES (?, ?, ?, ?, ?)').run(caseNumber, court, state, at, note.slice(0, 200))
  })
}

export interface NameAnswer {
  name: string
  tin: string
  conf: PartyConf
  orgName: string
  candidates: string
  at: number
}

export function readName(fold: string): NameAnswer | null {
  const r = getDb().prepare('SELECT name, tin, conf, org_name, candidates, at FROM party_names WHERE fold = ?').get(fold)
  return r ? { name: String(r.name), tin: String(r.tin), conf: String(r.conf) as PartyConf, orgName: String(r.org_name), candidates: String(r.candidates), at: Number(r.at) } : null
}

export function writeName(fold: string, a: NameAnswer): void {
  getDb().prepare('INSERT OR REPLACE INTO party_names (fold, name, tin, conf, org_name, candidates, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(fold, a.name.slice(0, 300), a.tin, a.conf, a.orgName.slice(0, 300), a.candidates.slice(0, 600), a.at)
}

export interface PartyRow {
  role: PartyRoleKey
  name: string
  kind: PartyKind
  tin: string
  tinSrc: TinSource
  conf: PartyConf
  orgName: string
}

/** the parties of the cases on one page (at most a hundred numbers) */
export function partiesOfCases(caseNumbers: readonly string[]): Map<string, PartyRow[]> {
  const out = new Map<string, PartyRow[]>()
  const nums = [...new Set(caseNumbers)].slice(0, 100)
  if (!nums.length) return out
  const rows = getDb().prepare(`SELECT case_number, role, name, kind, tin, tin_src, conf, org_name FROM order_parties WHERE case_number IN (${nums.map(() => '?').join(',')}) ORDER BY case_number, role DESC, idx`).all(...nums)
  for (const r of rows) {
    const k = String(r.case_number)
    const list = out.get(k) ?? []
    list.push({ role: String(r.role) as PartyRoleKey, name: String(r.name), kind: String(r.kind) as PartyKind, tin: String(r.tin), tinSrc: String(r.tin_src) as TinSource, conf: String(r.conf) as PartyConf, orgName: String(r.org_name) })
    out.set(k, list)
  }
  return out
}

/**
 * The case numbers where a party matches what the person typed: a nine-digit STIR exactly, or the words of a name (script- and legal-form-insensitive: the stored
 * `fold` is the Latin distinctive name). At most `limit` cases.
 */
export function casesOfParty(q: string, limit = 5000): Set<string> {
  const t = q.trim()
  const db = getDb()
  const rows = isTin(t)
    ? db.prepare('SELECT DISTINCT case_number FROM order_parties WHERE tin = ? LIMIT ?').all(t, limit)
    : (() => {
        const f = distinctiveName(t)
        return f.length >= 3 ? db.prepare("SELECT DISTINCT case_number FROM order_parties WHERE fold LIKE ? ESCAPE '\\' LIMIT ?").all(`%${f.replace(/[\\%_]/g, '\\$&')}%`, limit) : []
      })()
  return new Set(rows.map((r) => String(r.case_number)))
}

/**
 * «Qayta tekshirish»: the names that found nothing on orginfo or could not be chosen are forgotten (they would otherwise wait 14 days to be asked again) and the cases that hold one are
 * marked «to look at again» (state `error`, time 0: due at once). Their stored parties stay until the new look replaces them; the court pages are stored, so a look costs orginfo searches only.
 * `cases` counts every case waiting (an earlier press that no run finished still counts), so pressing again starts the run. Companies already settled (and persons) are not touched. It asks no site: the job does, when the person starts it.
 */
export function recheckUnconfirmed(): { cases: number; names: number } {
  const db = getDb()
  let names = 0
  // names with several companies of EXACTLY that name stay as they are (only the order's text tells them apart): no new rule can settle them, so they are not asked again
  const same = JSON.stringify(
    db
      .prepare("SELECT fold, name, candidates FROM party_names WHERE tin = '' AND conf = 'ambiguous'")
      .all()
      .filter((r) => sameNameGroup(String(r.name), String(r.candidates).split('\n')))
      .map((r) => String(r.fold)),
  )
  db.transaction(() => {
    db.prepare(
        `UPDATE order_party_cases SET state = 'error', at = 0, note = 'qayta tekshirish' WHERE state = 'done'
         AND case_number IN (SELECT DISTINCT case_number FROM order_parties WHERE tin = '' AND conf IN ('ambiguous', 'none') AND kind <> 'person' AND fold NOT IN (SELECT value FROM json_each(?)))`,
      )
      .run(same)
    names = db.prepare("DELETE FROM party_names WHERE tin = '' AND conf IN ('ambiguous', 'none') AND fold NOT IN (SELECT value FROM json_each(?))").run(same).changes
  })
  // `cases` = EVERY case now waiting to be looked at again: the ones just marked and the ones an earlier press (or the migration) marked that no run has done yet
  const cases = Number(db.prepare("SELECT COUNT(*) n FROM order_party_cases WHERE state = 'error' AND at = 0").get()?.n ?? 0)
  return { cases, names }
}

/** a company's name as the ORDERS give it: the registered name orginfo returned, else the court's most frequent spelling; null when no party has this STIR */
export function partyNameOfTin(tin: string): string | null {
  const r = getDb().prepare("SELECT org_name, name, COUNT(*) n FROM order_parties WHERE tin = ? GROUP BY org_name, name ORDER BY (org_name <> '') DESC, n DESC, name LIMIT 1").get(tin)
  if (!r) return null
  return String(r.org_name || r.name) || null
}

/**
 * The ONE sure STIR the same name already has in another case (the court gave it for that case, the exact name was on orginfo, or the person confirmed it), or null when there is none or
 * there are two different ones. A name settled once is settled everywhere: no request.
 */
export function sureStirOfFold(fold: string): { tin: string; orgName: string } | null {
  const rows = getDb().prepare(`SELECT tin, MAX(org_name) org FROM order_parties WHERE fold = ? AND tin <> '' AND conf IN (${SURE_SQL}) GROUP BY tin LIMIT 2`).all(fold)
  return rows.length === 1 ? { tin: String(rows[0]!.tin), orgName: String(rows[0]!.org ?? '') } : null
}

export function partiesStats(): PartiesStats {
  const db = getDb()
  const one = (sql: string): number => Number(db.prepare(sql).get()?.n ?? 0)
  return {
    cases: one("SELECT COUNT(*) n FROM order_party_cases WHERE state = 'done'"),
    absent: one("SELECT COUNT(*) n FROM order_party_cases WHERE state = 'absent'"),
    failed: one("SELECT COUNT(*) n FROM order_party_cases WHERE state = 'error' AND at > 0"),
    marked: one("SELECT COUNT(*) n FROM order_party_cases WHERE state = 'error' AND at = 0"),
    parties: one('SELECT COUNT(*) n FROM order_parties'),
    withTin: one("SELECT COUNT(*) n FROM order_parties WHERE tin <> ''"),
    unconfirmed: one("SELECT COUNT(*) n FROM order_parties WHERE tin = '' AND conf IN ('ambiguous', 'none')"),
    names: one('SELECT COUNT(*) n FROM party_names'),
  }
}

// ---- the backup (`parties:<yy>` buckets: lib/orders-buckets) -----------------------------------------------------------

/** a case's parties as one line of a `parties:<yy>` bucket: [case, court, looked at, [[role, name, STIR, how sure, kind, source, orginfo's name]]] */
export interface PartyLineCase {
  caseNumber: string
  court: string
  at: number
  parties: Array<[PartyRoleKey, string, string, PartyConf, PartyKind, TinSource, string]>
}

/** every case that was looked at AND has parties, in case-number order, read in pages (the table is never held whole by one query) */
export function* eachPartyCase(pageRows = 20_000): Generator<PartyLineCase> {
  const db = getDb()
  let after = ''
  for (;;) {
    const rows = db
      .prepare(
        `SELECT c.case_number, c.court, c.at, p.role, p.name, p.tin, p.conf, p.kind, p.tin_src, p.org_name FROM order_party_cases c JOIN order_parties p ON p.case_number = c.case_number
         WHERE c.state = 'done' AND c.case_number > ? ORDER BY c.case_number, p.role DESC, p.idx LIMIT ?`,
      )
      .all(after, pageRows)
    if (!rows.length) return
    const complete = rows.length < pageRows
    // a page may end inside a case: that case is read again from the next page
    const lastCase = String(rows[rows.length - 1]!.case_number)
    let cur: PartyLineCase | null = null
    for (const r of rows) {
      const n = String(r.case_number)
      if (!complete && n === lastCase) break
      if (!cur || cur.caseNumber !== n) {
        if (cur) yield cur
        cur = { caseNumber: n, court: String(r.court), at: Number(r.at), parties: [] }
      }
      cur.parties.push([String(r.role) as PartyRoleKey, String(r.name), String(r.tin), String(r.conf) as PartyConf, String(r.kind) as PartyKind, String(r.tin_src) as TinSource, String(r.org_name)])
    }
    if (cur) yield cur
    if (complete) return
    after = rows.findLast((r) => String(r.case_number) !== lastCase)?.case_number as string
    if (!after) return // one case with more parties than a page: cannot happen with real data
  }
}

/** a small signature of what the bucket would hold (the automatic backup asks it every few minutes): how many cases were looked at and when the last one was */
export function partiesFingerprint(): string {
  try {
    const r = getDb().prepare("SELECT COUNT(*) n, COALESCE(MAX(at), 0) t FROM order_party_cases WHERE state = 'done'").get()
    return `parties:${Number(r?.n ?? 0)}:${Number(r?.t ?? 0)}`
  } catch {
    return ''
  }
}

/** put one case from a backup into the database unless this computer has looked at it LATER (then it is left alone) */
export function importPartyCase(c: PartyLineCase): boolean {
  const mine = caseState(c.caseNumber)
  if (mine && mine.state === 'done' && mine.at >= c.at) return false
  saveCase(
    c.caseNumber,
    c.court,
    c.parties.map(([role, name, tin, conf, kind, tinSrc, orgName], idx) => ({ role, name, tin, fold: '', idx, kind, tinSrc, conf, orgName })).map((p) => ({ ...p, fold: foldOf(p.name) })),
    'done',
    'zaxiradan',
    c.at,
  )
  return true
}

const foldOf = (name: string): string => distinctiveName(name) || name.toLowerCase().slice(0, 100)
