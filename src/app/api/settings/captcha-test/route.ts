import { guard } from '@/server/middleware'
import { jsonOk } from '@/server/envelope'
import { testReader } from '@/lib/captcha-test'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/settings/captcha-test?limit=300 → { stored, tested, correct, unreadable, accuracyPercent, misses, ms }
 * The local captcha reader against this computer's own picture base (the newest `limit` pictures the site accepted an answer for): how many it would have got right. A click in
 * Settings › Captcha. Local only: no site is asked and no model is called.
 */
export const GET = guard(async (req) => jsonOk(await testReader(Number(new URL(req.url).searchParams.get('limit')) || 300)))
