import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { StirQuery } from '@/core/schemas'
import { summarizeParty, type PartyHistoryRow } from '@/core/party-history'
import { SURE_CONFS, type PartyRoleKey } from '@/core/order-parties'
import { getDb } from '@/lib/db'
import { allOrders } from '@/lib/public-orders/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/public-orders/party-history?stir=… → what the stored published orders say about this company: its cases as plaintiff / defendant / third party, how the
 * standing orders ended, the busiest courts and judges (`core/party-history`). Local disk only: no site is asked.
 */
export const GET = guard(async (req) => {
  const stir = new URL(req.url).searchParams.get('stir') ?? ''
  if (!StirQuery.safeParse(stir).success) return jsonFail('STIR aynan 9 ta raqamdan iborat boʻlishi kerak', 'bad_request', 400)
  const rows: PartyHistoryRow[] = getDb()
    .prepare('SELECT case_number, role, conf FROM order_parties WHERE tin = ?')
    .all(stir)
    .map((r) => ({ caseNumber: String(r.case_number), role: String(r.role) as PartyRoleKey, sure: (SURE_CONFS as readonly string[]).includes(String(r.conf)) }))
  if (!rows.length) return jsonOk(summarizeParty([], []))
  const cases = new Set(rows.map((r) => r.caseNumber))
  const orders = (await allOrders()).filter((o) => cases.has(o.caseNumber))
  return jsonOk(summarizeParty(rows, orders))
}, { rateLimit: false })
