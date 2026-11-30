import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { validateFilterSearch } from '@/core/public-orders'
import { listFilterCatalog, listJudges, probeFilters } from '@/lib/public-orders/source'
import { cachedCatalog, keepCatalog } from '@/lib/public-orders/filter-cache'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * The filter form's dictionaries (lib/public-orders/source): courts, categories and document types for a court type; the judges of a chosen court.
 *   GET  ?type=ECONOMIC                              → courts (each with its level), categories, document types   ·   &court=<id> → that court's judges
 *        (the same whatever the instance: verified on the live site, see `dictionaryPaths`)
 *        (each part on its own; `errors` says which could not be read). Kept on disk for a week (lib/public-orders/filter-cache); a part that failed is not kept.
 *   POST { action: 'probe', type } → the diagnostic (shown only when the lists could not be read): the SHAPE of the dictionary answers, as text
 */
export const GET = guard(async (req) => {
  const u = new URL(req.url)
  const v = validateFilterSearch({ courtType: u.searchParams.get('type') ?? '', courtId: u.searchParams.get('court') ?? '' })
  if (!v.ok) return jsonFail(v.error, 'bad_request', 400)
  const key = `v2|${v.value.courtType}|${v.value.courtId ?? ''}` // v2: categories merged, courts with their level
  const hit = await cachedCatalog(key)
  if (hit) return jsonOk(hit)
  try {
    const catalog = v.value.courtId ? await listJudges(v.value.courtId) : await listFilterCatalog(v.value.courtType)
    await keepCatalog(key, catalog)
    return jsonOk(catalog)
  } catch (e) {
    return jsonFail(e instanceof Error ? e.message : 'Filtrlarni olib boʻlmadi', 'upstream_error', 502)
  }
})

export const POST = guard(
  async (req) => {
    let body: { action?: unknown; type?: unknown } | null = null
    try {
      body = await req.json()
    } catch {
      /* falls through */
    }
    if (body?.action !== 'probe') return jsonFail("action 'probe' kerak", 'bad_request', 400)
    const v = validateFilterSearch({ courtType: body.type })
    if (!v.ok) return jsonFail(v.error, 'bad_request', 400)
    try {
      return jsonOk({ text: await probeFilters(v.value.courtType) })
    } catch (e) {
      return jsonFail(e instanceof Error ? e.message : 'Tekshirib boʻlmadi', 'upstream_error', 502)
    }
  },
  { maxBodyBytes: 1024 },
)
