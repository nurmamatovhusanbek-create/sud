import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { clampDownloadLanes } from '@/core/public-orders'
import { readDownloadLanes, writeDownloadLanes } from '@/lib/public-orders/download-settings'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * How many order files are downloaded at once (see `DOWNLOAD_LANES` in core/public-orders).
 *   GET  → { lanes }
 *   POST { lanes: 1..10 } → { lanes }   (takes effect on the next order the job starts; nothing is started by it)
 */
export const GET = guard(async () => jsonOk({ lanes: readDownloadLanes() }), { rateLimit: false })

export const POST = guard(
  async (req) => {
    let body: { lanes?: unknown } | null = null
    try {
      body = await req.json()
    } catch {
      /* falls through */
    }
    if (typeof body?.lanes !== 'number') return jsonFail('lanes (1 dan 10 gacha son) kerak', 'bad_request', 400)
    writeDownloadLanes(clampDownloadLanes(body.lanes))
    return jsonOk({ lanes: readDownloadLanes() })
  },
  { maxBodyBytes: 1024 },
)
