import { guard } from '@/server/middleware'
import { jsonOk } from '@/server/envelope'
import { dataGaps, gapScore } from '@/lib/data-gaps'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/data-gaps
 *   → what is missing per company, from what the database already holds (`lib/data-gaps`): the most to do first. Local database only: no site is asked and nothing is started.
 */
export const GET = guard(async () => {
  const now = Date.now()
  const gaps = dataGaps()
    .map((g) => ({ g, s: gapScore(g, now) }))
    .sort((a, b) => b.s - a.s || a.g.tin.localeCompare(b.g.tin))
    .map((x) => x.g)
  return jsonOk({ gaps })
})
