import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { validateFilterSearch } from '@/core/public-orders'
import { listFilterCatalog, listJudges, probeFilters } from '@/lib/public-orders/source'
import { cachedCatalog, keepCatalog } from '@/lib/public-orders/filter-cache'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * The filter form's dictionaries (lib/public-orders/source): courts, categories and document types for a court type; the judges of a chosen court.
 *   GET  ?type=ECONOMIC[&instance=FIRST]            → courts, categories, document types   ·   &court=<id> → that court's judges
 *        (they differ by INSTANCE: an appeal has its own courts and kinds of decision; `instance` is passed on to the site, see `dictionaryPaths`)
 *        (each part on its own; `errors` says which could not be read). Kept on disk for a week (lib/public-orders/filter-cache); a part that failed is not kept.
 *   POST { action: 'probe', type, instance? } → the diagnostic (shown only when the lists could not be read): the SHAPE of the dictionary answers, as text
 */
export const GET = guard(async (req) => {
  const u = new URL(req.url)
  const v = validateFilterSearch({ courtType: u.searchParams.get('type') ?? '', courtId: u.searchParams.get('court') ?? '', instance: u.searchParams.get('instance') ?? '' })
  if (!v.ok) return jsonFail(v.error, 'bad_request', 400)
  const key = `${v.value.courtType}|${v.value.instance ?? ''}|${v.value.courtId ?? ''}`
  const hit = await cachedCatalog(key)
  if (hit) return jsonOk(hit)
  try {
    const catalog = v.value.courtId ? await listJudges(v.value.courtId, v.value.instance) : await listFilterCatalog(v.value.courtType, v.value.instance)
    await keepCatalog(key, catalog)
    return jsonOk(catalog)
  } catch (e) {
    return jsonFail(e instanceof Error ? e.message : 'Filtrlarni olib boʻlmadi', 'upstream_error', 502)
  }
})

export const POST = guard(
  async (req) => {
    let body: { action?: unknown; type?: unknown; instance?: unknown } | null = null
    try {
      body = await req.json()
    } catch {
      /* falls through */
    }
    if (body?.action !== 'probe') return jsonFail("action 'probe' kerak", 'bad_request', 400)
    const v = validateFilterSearch({ courtType: body.type, instance: body.instance })
    if (!v.ok) return jsonFail(v.error, 'bad_request', 400)
    try {
      return jsonOk({ text: await probeFilters(v.value.courtType, v.value.instance) })
    } catch (e) {
      return jsonFail(e instanceof Error ? e.message : 'Tekshirib boʻlmadi', 'upstream_error', 502)
    }
  },
  { maxBodyBytes: 1024 },
)
