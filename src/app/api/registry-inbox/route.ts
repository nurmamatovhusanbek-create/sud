import { guard } from '@/server/middleware'
import { jsonOk } from '@/server/envelope'
import { takeInbox } from '@/lib/registry-inbox'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * POST /api/registry-inbox → { entries: [{ tin, on, name, at }] }: what the bot asked for that the BROWSER applies («Kuzatuvga olish» / «Kuzatuvdan olish» pressed in the bot;
 * `lib/registry-inbox`). Taking empties it. Local database only: no site is asked and nothing is started.
 */
export const POST = guard(async () => jsonOk({ entries: takeInbox() }), { rateLimit: false, maxBodyBytes: 64 })
