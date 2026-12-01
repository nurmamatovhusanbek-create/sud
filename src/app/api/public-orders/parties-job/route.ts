import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { partyJob } from '@/lib/public-orders/party-job-real'
import { partiesStats } from '@/lib/public-orders/party-store'
import { readPartySettings, writePartySettings } from '@/lib/public-orders/party-settings'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * «Tomonlar» (lib/public-orders/party-job): who the plaintiff and the defendant of each order's case are, and each company's STIR (court case page → orginfo).
 *
 *   GET   → { state, stats }  (the job's state and what the database holds)
 *   POST  { action: 'start', scope: 'downloaded' | 'all' } | { action: 'stop' } (pause: at once, what was done stays) | { action: 'clear' } (dismiss the report)
 *         | { action: 'settings', afterDownload: boolean } (the person's switch: settle parties after each download, go on with the sites when a run ends)
 *
 * Starting is a click (nothing starts by itself). Starting again goes on from the next case: a case looked at is not looked at again.
 */
const view = () => ({ state: partyJob().state(), stats: partiesStats(), settings: readPartySettings() })

export const GET = guard(async () => jsonOk(view()), { rateLimit: false })

export const POST = guard(
  async (req) => {
    let body: { action?: unknown; scope?: unknown; afterDownload?: unknown } | null = null
    try {
      body = await req.json()
    } catch {
      /* falls through */
    }
    const job = partyJob()
    if (body?.action === 'start') {
      const r = job.start(body.scope === 'all' ? 'all' : 'downloaded')
      return r.ok ? jsonOk(view()) : jsonFail(r.error, 'bad_request', 409)
    }
    if (body?.action === 'stop') {
      job.stop()
      return jsonOk(view())
    }
    if (body?.action === 'settings') {
      writePartySettings({ afterDownload: (body as { afterDownload?: unknown }).afterDownload === true })
      return jsonOk(view())
    }
    if (body?.action === 'clear') {
      job.clear()
      return jsonOk(view())
    }
    return jsonFail("action 'start', 'stop', 'clear' yoki 'settings' kerak", 'bad_request', 400)
  },
  { maxBodyBytes: 4 * 1024 },
)
