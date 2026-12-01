import { guard } from '@/server/middleware'
import { jsonOk } from '@/server/envelope'
import { partiesGap } from '@/lib/public-orders/party-gap'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/public-orders/parties-gap → { looked, companies: [{ tin, name, inOrders, known, missing, missingByCourt, partialMissing }] }
 * For each scraped company: the cases the ORDERS show for it (a party with its STIR) that its lists, found cases and bills do not hold. A count: it changes nothing and asks no site.
 */
export const GET = guard(async () => jsonOk(partiesGap()), { rateLimit: false })
