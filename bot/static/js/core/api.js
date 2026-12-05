// The only module that calls the server. Every call carries Telegram's signed launch data; a failure is an ApiError with a sentence for the person.
import { initData } from './auth.js'
import { rememberBuild } from '../ui/update.js'

export class ApiError extends Error {}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('aborted', 'AbortError')) }, { once: true })
})

/**
 * A GET. When the server cannot be reached at all (a free host that is waking up, a deploy in progress, a bad moment on the phone's network) it is asked again twice
 * (after 1.5 s and 4 s) before the person is told; a refusal or an error ANSWER is never repeated. The error names the status so a report can be traced in the host's log.
 */
export async function get(path, { signal } = {}) {
  let res
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(path, { headers: { 'x-init-data': initData }, signal })
      break
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      if (attempt >= 2) throw new ApiError('Serverga ulanib boʻlmadi (server uygʻonayotgan boʻlishi mumkin: bir daqiqadan soʻng qayta urining)')
      await wait(attempt === 0 ? 1500 : 4000, signal)
    }
  }
  const body = await res.json().catch(() => null)
  if (!body || body.ok !== true) throw new ApiError(body?.error || `Server javob bermadi (${res.status} ${path.split('?')[0]})`)
  return body
}

/** a POST with a JSON body (the two order actions); the same envelope and the same refusals as `get` */
export async function post(path, body, { signal } = {}) {
  let res
  try {
    res = await fetch(path, { method: 'POST', headers: { 'x-init-data': initData, 'content-type': 'application/json' }, body: JSON.stringify(body), signal })
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    throw new ApiError('Serverga ulanib boʻlmadi: qayta urining')
  }
  const out = await res.json().catch(() => null)
  if (!out || out.ok !== true) throw new ApiError(out?.error || `Server javob bermadi (${res.status} ${path})`)
  return out
}

/**
 * Wait until the bot has read the backup. A host that has just woken from sleep needs a few seconds (sometimes a minute) to read it, and the first screen would
 * only say «Zaxira hali yuklanmagan». `/health` is public and cheap. Resolves `{ ready: true }`, or `{ ready: false, error }` when the bot says it cannot read
 * the backup (waiting will not help), or `{ ready: false, timeout: true }` after `maxMs` (the screens then show their own error with a retry).
 */
export async function waitForBackup({ onStatus, maxMs = 75_000 } = {}) {
  const t0 = Date.now()
  for (;;) {
    let info = null
    try {
      const c = new AbortController()
      const stop = setTimeout(() => c.abort(), 8000)
      const res = await fetch('/health', { signal: c.signal, cache: 'no-store' })
      clearTimeout(stop)
      info = await res.json()
      rememberBuild(info?.build) // the page's own version: what /health says at the start
    } catch { info = null }
    if (info?.ready) return { ready: true }
    const waited = Date.now() - t0
    if (info && info.error && info.failures >= 3) return { ready: false, error: info.error }
    if (waited > maxMs) return { ready: false, timeout: true }
    onStatus?.(info ? (waited > 20_000 ? 'Zaxira katta: oʻqilmoqda, biroz kuting…' : 'Zaxira oʻqilmoqda…') : 'Server uygʻonmoqda…')
    await new Promise((r) => setTimeout(r, 1500))
  }
}

const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString()

export const api = {
  /** who this is and what is open to them (works for a person who is not in) → { me: { id, name, role, admin, member, feats, features, requested } } */
  me: (o) => get('/api/me', o),
  /** «Ruxsat soʻrash» → { status: 'sent' | 'waiting' | 'full' } */
  requestAccess: (o) => post('/api/access/request', {}, o),
  /** the person's reminder settings, and one change (`data` is the chat button's code: m:0900, e:off, d:14, c:<STIR>, c:all) */
  prefs: (o) => get('/api/prefs', o),
  prefsPress: (data, o) => post('/api/prefs', { data }, o),
  /** the admin's panel: the people and the requests; one action on a person; one decision on a request */
  adminUsers: (o) => get('/api/admin/users', o),
  adminUser: (body, o) => post('/api/admin/user', body, o),
  adminRequest: (body, o) => post('/api/admin/request', body, o),
  /** the «Kuzatuvga olish» requests waiting for the admin; one decision (`approve` / `reject` with a `tin`) or `approve_all` */
  adminWatchRequests: (o) => get('/api/admin/watch-requests', o),
  adminWatchRequest: (body, o) => post('/api/admin/watch-request', body, o),
  /** remote control (admin): the screen's state; this phone's fingerprint secret (needs the password); one command with a proof */
  adminRemote: (o) => get('/api/admin/remote', o),
  adminRemoteEnroll: (proof, o) => post('/api/admin/remote/enroll', { proof }, o),
  adminRemoteCommand: (body, o) => post('/api/admin/remote/command', body, o),
  companies: (o) => get('/api/companies', o),
  /** the person's notification inbox (at most five, newest first): { notices: [{ id, at, kind, text, tin, read }], unread }; `readNotices(upto)` = the page showed them (two ticks) */
  notices: (o) => get('/api/notices', o),
  readNotices: (upto, o) => post('/api/notices/read', { upto }, o),
  /** the companies the published orders name as a party and the backup does not scrape: { q, offset, limit } → { total, rows: [{ tin, name, orders, cases, plaintiff, defendant, third }] } */
  partyCompanies: (p, o) => get(`/api/party-companies?${q(p)}`, o),
  search: (text, o) => get(`/api/search?${q({ q: text })}`, o),
  caseOf: (num, o) => get(`/api/case?${q({ num })}`, o),
  bill: (num, o) => get(`/api/bill?${q({ num })}`, o),
  /** a page of the upcoming hearings: { days, tin, q, offset, limit } → { page: { today, total, rows, companies, ranges } } */
  hearings: (p, o) => get(`/api/hearings?${q(p)}`, o),
  overview: (tin, o) => get(`/api/overview?${q({ tin })}`, o),
  company: (tin, o) => get(`/api/company?${q({ tin })}`, o),
  companyCases: (p, o) => get(`/api/company/cases?${q(p)}`, o),
  companyBills: (p, o) => get(`/api/company/bills?${q(p)}`, o),
  /** court orders: `{ case }` one case, `{ tin, offset, limit }` a company, or the filtered page `{ q, court, result, saved, year, offset, limit }` → { orders } */
  orders: (p, o) => get(`/api/orders?${q(p)}`, o),
  /** a judge's or a court's profile: { kind: 'judge' | 'court', value } → { profile } */
  orderProfile: (p, o) => get(`/api/orders/profile?${q(p)}`, o),
  /** a company's file across the orders: { tin } → { opponent } (null when no order names it) */
  orderOpponent: (p, o) => get(`/api/orders/opponent?${q(p)}`, o),
  /** «CSV yuborish»: the orders the filters match (the list's own fields) go to the person's chat as a CSV file → { rows, total } */
  ordersExport: (p, o) => post('/api/orders/export', p, o),
  /** «Botga yuborish»: the bot sends the order's PDF to the person's chat */
  ordersSend: (pdfId, o) => post('/api/orders/send', { pdfId }, o),
  /** «Yuklash»: ask the app to download an order that was found but not downloaded → { status, message } */
  ordersDownload: (pdfId, o) => post('/api/orders/download', { pdfId }, o),
  /** «Kuzatuvga olish» (on) / «Kuzatuvdan olish» (off): ask the app to take a company into or off its watch list → { status, message } */
  watch: (tin, on, o) => post('/api/watch', { tin, on }, o),
}
