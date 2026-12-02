import { PUBLIC_INSTANCE_ORDER, type StoredOrder } from './public-orders'
import type { PartyRoleKey } from './order-parties'

/**
 * What the published orders say about ONE company (a STIR): in how many cases it is the plaintiff, the defendant, a third party, how the orders of those cases ended and
 * in which courts and before which judges. Only a CONFIRMED STIR counts (the court gave it, one of our companies, the exact name on orginfo); cases that rest on a weaker
 * match are counted apart (`weak`) and never in the figures. NO win / loss is derived: for a plaintiff «daʼvo rad etilgan» is a loss and for a defendant a win, but a
 * case also has partial results and several instances, so the figures stay the court's own words, per role.
 *
 * A case counts once, with the order of its LATEST instance (the one that stands now).
 */

export interface PartyHistoryRow {
  caseNumber: string
  role: PartyRoleKey
  /** the STIR claim is confirmed (not partial / brand / liquidated) */
  sure: boolean
}

export interface PartyHistory {
  /** distinct cases with a confirmed STIR */
  cases: number
  /** distinct cases that rest on a weaker name match only: not in any figure below */
  weak: number
  /** per role: cases, and how the standing order of those cases ended (`''` = the result is not given) */
  roles: Array<{ role: PartyRoleKey; cases: number; results: Array<{ result: string; n: number }> }>
  /** the busiest courts and judges (at most `TOP` each), by cases */
  courts: Array<{ name: string; n: number }>
  judges: Array<{ name: string; n: number }>
}

const TOP = 3
const ROLE_ORDER: PartyRoleKey[] = ['defendant', 'plaintiff', 'third']

const rank = (instance: string): number => {
  const i = PUBLIC_INSTANCE_ORDER.indexOf(instance)
  return i < 0 ? -1 : i
}

const top = (counts: Map<string, number>): Array<{ name: string; n: number }> =>
  [...counts.entries()]
    .filter(([name]) => name)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP)
    .map(([name, n]) => ({ name, n }))

export function summarizeParty(rows: readonly PartyHistoryRow[], orders: readonly StoredOrder[]): PartyHistory {
  // the order that stands: of a case's orders, the one of the latest instance (the later one when two are of the same)
  const standing = new Map<string, StoredOrder>()
  for (const o of orders) {
    const cur = standing.get(o.caseNumber)
    if (!cur || rank(o.instance) >= rank(cur.instance)) standing.set(o.caseNumber, o)
  }
  const sure = new Map<string, Set<PartyRoleKey>>()
  const weakCases = new Set<string>()
  for (const r of rows) {
    if (r.sure) {
      const s = sure.get(r.caseNumber) ?? new Set<PartyRoleKey>()
      s.add(r.role)
      sure.set(r.caseNumber, s)
    }
  }
  for (const r of rows) if (!r.sure && !sure.has(r.caseNumber)) weakCases.add(r.caseNumber)

  const roleCases = new Map<PartyRoleKey, Map<string, number>>() // role → result → cases
  const roleN = new Map<PartyRoleKey, number>()
  const courts = new Map<string, number>()
  const judges = new Map<string, number>()
  for (const [caseNumber, roles] of sure) {
    const o = standing.get(caseNumber)
    for (const role of roles) {
      roleN.set(role, (roleN.get(role) ?? 0) + 1)
      const m = roleCases.get(role) ?? new Map<string, number>()
      const key = o?.result ?? ''
      m.set(key, (m.get(key) ?? 0) + 1)
      roleCases.set(role, m)
    }
    if (o?.court) courts.set(o.court, (courts.get(o.court) ?? 0) + 1)
    if (o?.judge) judges.set(o.judge, (judges.get(o.judge) ?? 0) + 1)
  }
  return {
    cases: sure.size,
    weak: weakCases.size,
    roles: ROLE_ORDER.filter((r) => roleN.has(r)).map((role) => ({
      role,
      cases: roleN.get(role)!,
      results: [...roleCases.get(role)!.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([result, n]) => ({ result, n })),
    })),
    courts: top(courts),
    judges: top(judges),
  }
}
