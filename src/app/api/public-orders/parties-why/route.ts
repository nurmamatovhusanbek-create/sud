import { guard } from '@/server/middleware'
import { jsonOk } from '@/server/envelope'
import { partiesWhy } from '@/lib/public-orders/party-why'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/public-orders/parties-why → how the parties divide (confirmed STIR, weak STIR, persons, no STIR) and WHY the companies with no STIR have none: the reasons with their
 * counts, and the most frequent names. A count over the database: it changes nothing and asks no site.
 */
export const GET = guard(async () => jsonOk(partiesWhy()), { rateLimit: false })
