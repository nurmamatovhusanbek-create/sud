import { guard } from '@/server/middleware'
import { jsonOk } from '@/server/envelope'
import { sharedOpponents } from '@/lib/shared-opponents'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/shared-opponents
 *   → the companies (a confirmed STIR) that stand on the other side of the cases of several of OUR companies, or that come back again and again against one
 *     (`lib/shared-opponents`). Local database only: no site is asked.
 */
export const GET = guard(async () => jsonOk({ opponents: sharedOpponents() }))
