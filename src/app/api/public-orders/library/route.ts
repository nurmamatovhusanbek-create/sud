import { guard } from '@/server/middleware'
import { jsonOk } from '@/server/envelope'
import { PUBLIC_COURT_TYPES, searchLibrary, type LibraryStatus, type PublicCourtType } from '@/core/public-orders'
import { allOrders } from '@/lib/public-orders/store'
import { listPdfs, syncDownloads } from '@/lib/public-orders/pdf-store'
import { readHidden } from '@/lib/public-orders/hidden-store'
import { casesOfParty, partiesOfCases } from '@/lib/public-orders/party-store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MAX_PAGE = 100
const INSTANCES = ['FIRST', 'APPEAL', 'CASSATION', 'INSPECTION']

/**
 * GET /api/public-orders/library?q=&status=saved|gone|never|hidden|all&court=ECONOMIC|CIVIL|ADMINISTRATIVE|CRIMINAL&instance=FIRST|…&page=1&size=25
 * The Qarorlar page: the orders stored locally, each marked with whether its PDF is already on this computer, filtered
 * and paged on the server. Local disk only, never the upstream (so it is exempt from the scrape rate limit). Every
 * filter value is checked against a fixed list: nothing the client sends is used as anything but a comparison.
 */
export const GET = guard(async (req) => {
  const sp = new URL(req.url).searchParams
  const size = Math.min(MAX_PAGE, Math.max(1, Math.trunc(Number(sp.get('size'))) || 25))
  const page = Math.max(1, Math.trunc(Number(sp.get('page'))) || 1)
  const st = sp.get('status')
  const status: LibraryStatus = st === 'saved' || st === 'gone' || st === 'never' || st === 'hidden' ? st : 'all'
  const court = sp.get('court') ?? ''
  const instance = sp.get('instance') ?? ''
  const t0 = performance.now()
  const lap = { orders: 0, files: 0 }
  const [orders, saved, hidden] = await Promise.all([
    allOrders().then((x) => ((lap.orders = performance.now() - t0), x)),
    listPdfs().then((x) => ((lap.files = performance.now() - t0), x)),
    readHidden(),
  ])
  const t1 = performance.now()
  const history = await syncDownloads(saved) // the log of what was ever saved (+ files found on disk that it did not know)
  const t2 = performance.now()
  const q = (sp.get('q') ?? '').slice(0, 80)
  const r = searchLibrary(orders, saved, history, {
    q,
    status,
    courtType: (PUBLIC_COURT_TYPES as string[]).includes(court) ? (court as PublicCourtType) : '',
    instance: INSTANCES.includes(instance) ? instance : '',
    hidden,
    partyCases: q ? casesOfParty(q) : undefined, // a name or a STIR typed in the box finds the orders whose case has that party
    offset: (page - 1) * size,
    limit: size,
  })
  const total = performance.now() - t0
  // a slow answer says where the time went (so a slow disk is told apart from a slow search)
  if (total > 400) console.log(`[orders-library] ${total.toFixed(0)} ms: qarorlar ${lap.orders.toFixed(0)} · PDF roʻyxati ${lap.files.toFixed(0)} · yuklash jurnali ${(t2 - t1).toFixed(0)} · qidiruv ${(performance.now() - t2).toFixed(0)} (${orders.length} qaror, ${saved.size} PDF)`)
  // the parties of the cases on this page, when the parties job has looked at them
  const byCase = partiesOfCases(r.items.map((i) => i.caseNumber))
  const items = r.items.map((i) => {
    const ps = byCase.get(i.caseNumber)
    return ps ? { ...i, parties: ps.map((x) => ({ role: x.role, name: x.name, kind: x.kind, tin: x.tin, conf: x.conf })) } : i
  })
  return jsonOk({ ...r, items, page, size, savedPdfs: saved.size, stored: orders.length })
}, { rateLimit: false })
