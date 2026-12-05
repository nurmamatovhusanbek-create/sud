import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { validateFilterSearch, type FilterSearch } from '@/core/public-orders'
import { filterSearch } from '@/lib/public-orders/filter-job-real'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * «Filtr boʻyicha olish» (lib/public-orders/filter-job): the site's own filtered list (court, dates, instance), read page by page into the order records.
 *
 *   GET   → the search's state (phase, page, rows, how many were new)
 *   POST  { action: 'start', filter: { courtType, courtId?, startDate?, endDate?, instance?, … } } | { action: 'stop' } (PAUSE: at once, the place is kept) | { action: 'resume', filter? } (from the kept page of that search; none = the one shown) | { action: 'forget', key } (drop one saved place) | { action: 'clear' } (dismiss the report)
 *
 * `newOnly: true` (start) reads only the newest pages of a search that was read to the end once: it stops when two pages in a row bring nothing new.
 * `untilEnd: true` (start / resume) lifts the 60-page cap of one run to 1 000 pages: the pace and the saved place are the same.
 * Starting is a click (nothing starts by itself). The filter is validated: only values the site's list accepts reach its URL. The requests are paced like every other
 * call to the court-orders API, at most 60 pages (6 000 rows) per search.
 */
export const GET = guard(
  async () => {
    const job = filterSearch()
    await job.ready() // a search paused before a restart is still there to continue
    return jsonOk(job.state())
  },
  { rateLimit: false },
)

export const POST = guard(
  async (req) => {
    let body: { action?: unknown; filter?: unknown; key?: unknown; untilEnd?: unknown; newOnly?: unknown } | null = null
    try {
      body = await req.json()
    } catch {
      /* falls through */
    }
    const job = filterSearch()
    await job.ready()
    if (body?.action === 'resume') {
      let f: FilterSearch | undefined
      if (body.filter !== undefined) {
        const v = validateFilterSearch(body.filter) // a search of the saved list, named by its own filter
        if (!v.ok) return jsonFail(v.error, 'bad_request', 400)
        f = v.value
      }
      const r = job.resume(f, { untilEnd: body.untilEnd === true })
      return r.ok ? jsonOk(job.state()) : jsonFail(r.error, 'bad_request', 409)
    }
    if (body?.action === 'start') {
      const v = validateFilterSearch(body.filter)
      if (!v.ok) return jsonFail(v.error, 'bad_request', 400)
      const r = job.start(v.value, { untilEnd: body.untilEnd === true, newOnly: body.newOnly === true })
      return r.ok ? jsonOk(job.state()) : jsonFail(r.error, 'bad_request', 409)
    }
    if (body?.action === 'forget' && typeof body.key === 'string') {
      await job.forget(body.key.slice(0, 400))
      return jsonOk(job.state())
    }
    if (body?.action === 'stop') {
      job.stop()
      return jsonOk(job.state())
    }
    if (body?.action === 'clear') {
      job.clear()
      return jsonOk(job.state())
    }
    return jsonFail("action 'start' (filter bilan), 'stop', 'resume' yoki 'clear' kerak", 'bad_request', 400)
  },
  { maxBodyBytes: 16 * 1024 },
)
