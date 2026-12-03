import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { partyJob } from '@/lib/public-orders/party-job-real'
import { partiesStats, recheckUnconfirmed } from '@/lib/public-orders/party-store'
import { clampLanes } from '@/core/order-parties'
import { readPartySettings, writePartySettings } from '@/lib/public-orders/party-settings'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * «Tomonlar» (lib/public-orders/party-job): who the plaintiff and the defendant of each order's case are, and each company's STIR (court case page → orginfo).
 *
 *   GET   → { state, stats }  (the job's state and what the database holds)
 *   POST  { action: 'start', scope: 'downloaded' | 'all' } | { action: 'stop' } (pause: at once, what was done stays) | { action: 'clear' } (dismiss the report)
 *         | { action: 'recheck' } (the click on «Aniqlanmaganlarni qayta tekshirish»: forgets the names that found nothing or could not be chosen, marks their cases, and STARTS a run over exactly those cases. Refused while a run is going)
 *         | { action: 'settings', afterDownload?: boolean, lanes?: 1..6 } (the person's switches: settle parties after each download and go on with the sites when a run ends; how many orginfo lanes work at once. A field left out stays as it was)
 *
 * Starting is a click (nothing starts by itself). Starting again goes on from the next case: a case looked at is not looked at again.
 */
const view = () => ({ state: partyJob().state(), stats: partiesStats(), settings: readPartySettings() })

export const GET = guard(async () => jsonOk(view()), { rateLimit: false })

export const POST = guard(
  async (req) => {
    let body: { action?: unknown; scope?: unknown; afterDownload?: unknown; lanes?: unknown } | null = null
    try {
      body = await req.json()
    } catch {
      /* falls through */
    }
    const job = partyJob()
    if (body?.action === 'start') {
      const r = job.start(body.scope === 'all' ? 'all' : body.scope === 'recheck' ? 'recheck' : 'downloaded')
      return r.ok ? jsonOk(view()) : jsonFail(r.error, 'bad_request', 409)
    }
    if (body?.action === 'stop') {
      job.stop()
      return jsonOk(view())
    }
    if (body?.action === 'settings') {
      const cur = readPartySettings()
      writePartySettings({
        afterDownload: typeof body.afterDownload === 'boolean' ? body.afterDownload : cur.afterDownload,
        lanes: body.lanes === undefined ? cur.lanes : clampLanes(body.lanes),
      })
      return jsonOk(view())
    }
    if (body?.action === 'recheck') {
      if (job.state().phase === 'running') return jsonFail('Avval yurishni pauzaga qoʻying, keyin qayta tekshirishni belgilang.', 'bad_request', 409)
      const marked = recheckUnconfirmed()
      const started = marked.cases > 0 && job.start('recheck').ok
      return jsonOk({ ...view(), recheck: { ...marked, started } })
    }
    if (body?.action === 'clear') {
      job.clear()
      return jsonOk(view())
    }
    return jsonFail("action 'start', 'stop', 'clear', 'recheck' yoki 'settings' kerak", 'bad_request', 400)
  },
  { maxBodyBytes: 4 * 1024 },
)
