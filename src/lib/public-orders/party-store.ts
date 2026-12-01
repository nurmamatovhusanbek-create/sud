import 'server-only'
import { distinctiveName } from '@/core/classify'
import { isTin, type PartiesStats, type PartyConf, type PartyKind, type PartyRoleKey, type ResolvedParty, type TinSource } from '@/core/order-parties'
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

export function partiesStats(): PartiesStats {
  const db = getDb()
  const one = (sql: string): number => Number(db.prepare(sql).get()?.n ?? 0)
  return {
    cases: one("SELECT COUNT(*) n FROM order_party_cases WHERE state = 'done'"),
    absent: one("SELECT COUNT(*) n FROM order_party_cases WHERE state = 'absent'"),
    failed: one("SELECT COUNT(*) n FROM order_party_cases WHERE state = 'error'"),
    parties: one('SELECT COUNT(*) n FROM order_parties'),
    withTin: one("SELECT COUNT(*) n FROM order_parties WHERE tin <> ''"),
    unconfirmed: one("SELECT COUNT(*) n FROM order_parties WHERE tin = '' AND conf IN ('ambiguous', 'none')"),
    names: one('SELECT COUNT(*) n FROM party_names'),
  }
}
