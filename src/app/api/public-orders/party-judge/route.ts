import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { StirQuery } from '@/core/schemas'
import { getCompanyByTin } from '@/lib/orginfo'
import { applyJudgement, countForFold, listUnresolved, nameOfFold } from '@/lib/public-orders/party-judge'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * THE PERSON AS JUDGE (lib/public-orders/party-judge): the company names the automatic matching could not settle, and a way to settle one by hand.
 *
 *   GET ?q=&offset=&limit=   → { total, rows: [{ fold, name, kind, conf, parties, cases, candidates, queries }] }   (a local read: no site asked)
 *   POST { action: 'check', tin }          → { company: { tin, name, status, address, registered, director, url } } : ASKS orginfo for THAT STIR (one request, on the person's click); nothing is changed
 *   POST { action: 'apply', fold, tin }    → { parties, cases }: after the person saw the company and said yes: asks orginfo again (cached) so the registered name is the real one, signs the STIR
 *                                            on every party bearing that name, remembers the name. Refused when the STIR is not a company orginfo knows.
 */
export const GET = guard(async (req) => {
  const u = new URL(req.url)
  return jsonOk(listUnresolved({ q: u.searchParams.get('q') ?? '', offset: Number(u.searchParams.get('offset') ?? 0), limit: Number(u.searchParams.get('limit') ?? 20) }))
}, { rateLimit: false })

const summary = (c: NonNullable<Awaited<ReturnType<typeof getCompanyByTin>>>) => ({ tin: c.tin, name: c.officialName || c.shortName, status: c.status, address: c.address, registered: c.registeredDate, director: c.director, url: c.orgInfoUrl })

export const POST = guard(
  async (req) => {
    let body: { action?: unknown; tin?: unknown; fold?: unknown } | null = null
    try {
      body = await req.json()
    } catch {
      /* falls through */
    }
    if (!StirQuery.safeParse(body?.tin).success) return jsonFail('9 xonali STIR kerak', 'bad_request', 400)
    const tin = String(body!.tin)
    if (body?.action === 'check') {
      const c = await getCompanyByTin(tin).catch(() => null)
      return c ? jsonOk({ company: summary(c) }) : jsonFail(`STIR ${tin} orginfoda topilmadi (yoki sayt javob bermadi)`, 'not_found', 404)
    }
    if (body?.action === 'apply') {
      const fold = typeof body.fold === 'string' ? body.fold : ''
      if (!fold) return jsonFail('Nom kaliti (fold) kerak', 'bad_request', 400)
      if (countForFold(fold).parties === 0) return jsonFail('Bu nom uchun kutayotgan tomon yoʻq (allaqachon hal qilingan)', 'conflict', 409)
      const c = await getCompanyByTin(tin).catch(() => null)
      if (!c) return jsonFail(`STIR ${tin} orginfoda topilmadi: avval «Tekshirish» ni bosing`, 'not_found', 404)
      return jsonOk({ ...applyJudgement(fold, tin, c.officialName || c.shortName, nameOfFold(fold)), company: summary(c) })
    }
    return jsonFail("action 'check' yoki 'apply' kerak", 'bad_request', 400)
  },
  { maxBodyBytes: 2 * 1024 },
)
