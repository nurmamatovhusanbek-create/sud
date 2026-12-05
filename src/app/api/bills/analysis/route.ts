import { guard } from '@/server/middleware'
import { jsonOk, jsonFail } from '@/server/envelope'
import { StirQuery } from '@/core/schemas'
import { analyseBills } from '@/lib/bills-analysis'
import { billCountOf } from '@/lib/bills-store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/bills/analysis?inn=…
 *   → what the company's STORED bills say beyond the totals (`lib/bills-analysis`): months, the age of the overdue ones, courts, kinds, payers. Reads the
 *     local database only: no site is asked. `analysis: null` = no bills are stored yet.
 */
export const GET = guard(async (req) => {
  const inn = new URL(req.url).searchParams.get('inn') ?? ''
  if (!StirQuery.safeParse(inn).success) return jsonFail('STIR aynan 9 ta raqamdan iborat boʻlishi kerak', 'bad_request', 400)
  return jsonOk({ analysis: billCountOf(inn) > 0 ? analyseBills(inn) : null })
})
