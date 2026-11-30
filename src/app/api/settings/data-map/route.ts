import { guard } from '@/server/middleware'
import { jsonOk } from '@/server/envelope'
import { dataMap } from '@/lib/data-map'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** GET /api/settings/data-map → everything the app keeps on this computer (the database, the orders archive, small files, the last Telegram backup): counts and sizes only, no site is asked */
export const GET = guard(async () => jsonOk(await dataMap()), { rateLimit: false })
