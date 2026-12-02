import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { StirQuery } from '@/core/schemas'
import { readCompany } from '@/lib/company-meta'
import { listTelegramWatch, removeTelegramWatch } from '@/lib/telegram-watch'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * «Telegram orqali kuzatilayotgan» (`lib/telegram-watch`): the companies a person asked the bot to watch and the bot's admin approved. A list only: nothing here (or in the approval) reads
 * a court list, loads bills or starts Kuzatuv.
 *
 *   GET                       → { entries: [{ tin, name, by: [{ id, name }], at, scraped }] }  (`scraped`: the app's database knows the company)
 *   POST { action: 'remove', tin } → takes a company off the list (the ✕ on its card); what the app scraped for it stays. The bot learns it in the app's next pull.
 */
export const GET = guard(async () => jsonOk({ entries: listTelegramWatch().map((e) => ({ ...e, scraped: readCompany(e.tin) !== null })) }), { rateLimit: false })

export const POST = guard(
  async (req) => {
    let body: { action?: unknown; tin?: unknown } | null = null
    try {
      body = await req.json()
    } catch {
      /* falls through */
    }
    if (body?.action !== 'remove' || !StirQuery.safeParse(body.tin).success) return jsonFail("action 'remove' va 9 xonali STIR kerak", 'bad_request', 400)
    removeTelegramWatch(String(body.tin))
    return jsonOk({ entries: listTelegramWatch().map((e) => ({ ...e, scraped: readCompany(e.tin) !== null })) })
  },
  { rateLimit: false, maxBodyBytes: 1024 },
)
