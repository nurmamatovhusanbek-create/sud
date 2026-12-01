import { guard } from '@/server/middleware'
import { jsonOk } from '@/server/envelope'
import { partiesPlan } from '@/lib/public-orders/party-job-real'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/public-orders/parties-plan?scope=downloaded|all → { cases, free, stored, fetch, names, fetchNames, seconds }
 * What a «Tomonlar» run would cost, counted before it starts (a click on «Reja»): how many cases need no request, how many only orginfo, how many a court page first, how many
 * distinct company names, and the time at the job's pace. A local read of the database: it changes nothing and asks no site.
 */
export const GET = guard(async (req) => jsonOk(await partiesPlan(new URL(req.url).searchParams.get('scope') === 'all' ? 'all' : 'downloaded')), { rateLimit: false })
