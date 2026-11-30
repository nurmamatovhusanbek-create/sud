import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { validateFilterSearch, type CourtOption } from '@/core/public-orders'
import { listCourts } from '@/lib/public-orders/source'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const DAY = 24 * 3_600_000
const cache = new Map<string, { at: number; courts: CourtOption[] }>()

/** GET /api/public-orders/courts?type=ECONOMIC → the site's court dictionary for the filter form (kept a day: it hardly ever changes; an unreadable answer is not kept) */
export const GET = guard(async (req) => {
  const v = validateFilterSearch({ courtType: new URL(req.url).searchParams.get('type') ?? '' })
  if (!v.ok) return jsonFail(v.error, 'bad_request', 400)
  const type = v.value.courtType
  const hit = cache.get(type)
  if (hit && Date.now() - hit.at < DAY) return jsonOk({ courts: hit.courts })
  try {
    const courts = await listCourts(type)
    if (courts.length) cache.set(type, { at: Date.now(), courts })
    return jsonOk({ courts })
  } catch (e) {
    return jsonFail(e instanceof Error ? e.message : 'Sudlar roʻyxatini olib boʻlmadi', 'upstream_error', 502)
  }
})
