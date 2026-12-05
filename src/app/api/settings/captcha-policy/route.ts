import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { readerFirstTries, setReaderFirstTries } from '@/lib/captcha-policy'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * /api/settings/captcha-policy — how the captcha is solved (Settings › Captcha).
 *   GET  → { readerTries }  how many pictures of one token request the local reader takes before the paid model is asked (0 = the model answers whatever the reader cannot)
 *   POST { readerTries }    change it                                                                                       [privileged]
 */
export const GET = guard(async () => jsonOk({ readerTries: readerFirstTries() }), { rateLimit: false })

export const POST = guard(
  async (req) => {
    const body = (await req.json().catch(() => null)) as { readerTries?: unknown } | null
    if (!body || typeof body.readerTries !== 'number' || !Number.isFinite(body.readerTries)) return jsonFail('readerTries: son kerak (0–10)', 'bad_body', 400)
    return jsonOk({ readerTries: setReaderFirstTries(body.readerTries) })
  },
  { privileged: true },
)
