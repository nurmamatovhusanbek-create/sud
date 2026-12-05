import { h } from '../ui/h.js'
import { can } from '../core/me.js'
import { Bars, Button, Card, Columns, Empty, ErrorBox, Field, Hero, Kv, Pager, Row, Select, Skeletons, Stats, Tabs } from '../ui/components.js'
import { billWord } from '../ui/status.js'
import { api } from '../core/api.js'
import { toast } from '../ui/toast.js'
import { go, remember } from '../core/router.js'
import { pageSize, setPageSize } from '../core/page-size.js'
import { compact, dmy, has, money, num } from '../core/format.js'
import { d } from '../core/text.js'
import { Action, COURT, CopyButton, companyTitle, courtName, TopBar } from './common.js'
import { ordersTab } from './orders.js'
import { hearingsTab } from './hearings.js'
import { opponentCard } from './opponent.js'

/**
 * a paged list: `fetch(offset, limit)` → { total, rows }, `row(x)` → node, `summary(r)` → the line above. Pages of 10 / 30 / 50 / 100 (one choice for every list,
 * kept on this phone) with ‹ › and first / last, above AND below the rows. Replaces its own body.
 */
function Paged({ fetch, row, summary, empty }) {
  const body = h('div', { class: 'pager-anchor' })
  let page = 1
  let size = pageSize()
  async function load() {
    body.replaceChildren(Skeletons(2))
    try {
      const r = await fetch((page - 1) * size, size)
      const pages = Math.max(1, Math.ceil(r.total / size))
      if (page > pages) { page = pages; return load() }
      body.replaceChildren()
      if (!r.rows.length) { body.append(Empty(empty)); return }
      const turn = (n) => { page = n; load(); body.scrollIntoView({ block: 'start' }) }
      const resize = (n) => { size = n; setPageSize(n); page = 1; load() }
      const pager = (end = false) => Pager({ end, page, size, total: r.total, onPage: turn, onSize: resize })
      body.append(h('div', { class: 'section-label' }, summary(r)), pager(), h('div', { class: 'list' }, ...r.rows.map(row)), pager(true))
    } catch (e) {
      if (e?.name === 'AbortError') return
      body.replaceChildren(ErrorBox(e.message, load))
    }
  }
  load()
  return body
}

function casesPane(tin, route, signal) {
  const st = { court: route.court || '', q: route.q || '' }
  const host = h('div', { class: 'stack' })
  const filters = h('div', { class: 'screen__filters' })
  const results = h('div', {})
  const keep = () => remember({ ...route, name: 'company', tab: 'cases', court: st.court, q: st.q })
  const show = () => {
    results.replaceChildren(Paged({
      fetch: (offset, limit) => api.companyCases({ tin, court: st.court, q: st.q, offset, limit }, { signal }).then((j) => j.cases),
      row: (x) => Row({ icon: 'case', title: x.key, sub: `${courtName(x.court)} · 20${x.year}`, onOpen: () => go({ name: 'case', key: x.key }) }),
      summary: (r) => `${num(r.total)} ta ish`,
      empty: 'Ish topilmadi.',
    }))
  }
  api.companyCases({ tin, court: '', q: '', offset: 0, limit: 1 }, { signal }).then((j) => {
    const courts = j.cases.courts
    const choose = Select({ label: 'Sud turi', value: st.court, options: [{ value: '', label: `Hammasi · ${num(Object.values(courts).reduce((a, n) => a + n, 0))}` }, ...Object.keys(courts).map((k) => ({ value: k, label: `${COURT[k] || k} · ${num(courts[k])}` }))], onPick: (v) => { st.court = v; keep(); show() } })
    const field = Field({ placeholder: 'Ish raqami boʻyicha filtr…', value: st.q, compact: true, onInput: debounce((v) => { st.q = v.trim(); keep(); show() }) })
    filters.replaceChildren(field.el, h('div', { class: 'filters-grid' }, choose))
    show()
  }).catch((e) => { if (e?.name !== 'AbortError') host.replaceChildren(ErrorBox(e.message)) })
  host.append(filters, results)
  return host
}

/** a company's orders and hearings are the SAME screens as the home tabs (filters, counts, pages), fixed to this company */
const ordersPane = (tin, route, signal) => ordersTab(route, { signal }, { tin, where: { name: 'company', key: tin, tab: 'orders' } })
const hearingsPane = (tin, route, signal) => hearingsTab(route, { signal }, { tin, where: { name: 'company', key: tin, tab: 'hearings' } })

/** `where` = the route this pane lives in: a company screen's tab, or the home «Toʻlovlar» tab (which also remembers its company) */
export function billsPane(tin, years, route, signal, where = { name: 'company', tab: 'bills' }) {
  const first = years[0]
  const st = { year: route.year || String(first?.year ?? first ?? ''), q: route.q || '' }
  if (!st.year) return Empty('Kvitansiyalar zaxirada yoʻq.')
  const filters = h('div', { class: 'screen__filters' })
  const results = h('div', {})
  const keep = () => remember({ ...route, ...where, year: st.year, q: st.q })
  const show = () => {
    results.replaceChildren(Paged({
      fetch: (offset, limit) => api.companyBills({ tin, year: st.year, q: st.q, offset, limit }, { signal }).then((j) => j.bills),
      row: (x) => Row({ icon: 'bill', title: x.number, sub: [`${d(x.cat)} · ${money(x.amount)} · ${billWord(x.status)} · ${dmy(x.issued)}`, has(x.caseNumber) && `ish ${x.caseNumber}`].filter(Boolean).join(' · '), onOpen: () => go({ name: 'bill', key: x.number }) }),
      summary: (r) => `${num(r.total)} ta · jami ${money(r.sum)} · toʻlangan ${money(r.paid)}`,
      empty: 'Kvitansiya topilmadi.',
    }))
  }
  const choose = Select({ label: 'Yil', value: st.year, options: years.map((y) => ({ value: String(y.year ?? y), label: y.bills != null ? `${y.year} · ${num(y.bills)}` : String(y) })), onPick: (v) => { st.year = v; keep(); show() } })
  const field = Field({ placeholder: 'Kvitansiya yoki ish raqami, sud…', value: st.q, compact: true, onInput: debounce((v) => { st.q = v.trim(); keep(); show() }) })
  filters.append(field.el, h('div', { class: 'filters-grid' }, choose))
  show()
  return h('div', { class: 'stack' }, filters, results)
}

function debounce(fn, ms = 300) {
  let t = 0
  return (v) => { clearTimeout(t); t = setTimeout(() => fn(v), ms) }
}

function overviewPane(o, years, signal) {
  const courts = Object.entries(o.courts).sort((a, b) => b[1] - a[1])
  return h('div', { class: 'stack' },
    courts.length > 0 && Card({ title: 'Sud turlari boʻyicha ishlar' }, Bars(courts.map(([k, v]) => ({ label: COURT[k] || k, value: v, onPick: () => go({ name: 'company', key: o.tin, tab: 'cases', court: k }) })), { format: num })),
    o.byYear.length > 0 && Card({ title: 'Ishlar roʻyxatga olingan yil' }, Columns(o.byYear.map((y) => ({ label: y.year, a: y.cases })))),
    o.byYear.some((y) => y.bills > 0) && Card({ title: 'Toʻlovlar (ishga bogʻlangan) yil boʻyicha' }, Bars(o.byYear.filter((y) => y.bills > 0).reverse().map((y) => ({ label: String(y.year), value: y.bills, onPick: () => go({ name: 'company', key: o.tin, tab: 'bills', year: String(y.year) }) })), { format: num })),
    years.length === 0 && Empty('Kvitansiyalar zaxirada yoʻq.'),
    opponentCard(o.tin, signal))
}

/** the watch control under the company header: «Kuzatuvga olish» (asks the admin), the wait for his answer, or «Kuzatuvdan olish» for who may */
function watchControl(tin, watch, signal) {
  const state = watch?.state || 'off'
  // the button never disappears: while the admin has not answered it is a grey, pressed-in «waiting» button for the person who asked and for everybody else; a company somebody else put on the list says so
  const waiting = (label, note) => h('div', { class: 'stack' }, Button({ label, block: true, variant: 'tonal', disabled: true, class: 'btn--wait' }), h('p', { class: 'muted small hint', role: 'status' }, note))
  if (state === 'pending') return waiting('Admin tasdiqlashini kutmoqda', 'Soʻrov adminga yuborilgan. Tasdiqlansa, sizga bildirishnoma keladi.')
  if (state === 'on' && !watch.canRemove) return waiting('Kuzatuvda', 'Bu kompaniya Telegram orqali kuzatilmoqda. Uni faqat soʻragan odam yoki admin olib tashlay oladi.')
  const on = state === 'on'
  const host = h('div', {})
  // the app carries a request out at its next look (up to a minute): the control follows what the bot then knows, instead of staying as it was
  const follow = (want) => {
    let n = 0
    const t = setInterval(async () => {
      if (!host.isConnected || ++n > 24) return clearInterval(t)
      try {
        const { watch: w } = await api.overview(tin)
        if ((w?.state || 'off') === want) {
          clearInterval(t)
          host.replaceChildren(watchControl(tin, w, signal))
          toast(want === 'off' ? 'Kuzatuvdan olindi' : 'Kuzatuvga olindi')
        }
      } catch { /* the next look tries again */ }
    }, 8000)
  }
  const draw = () => host.replaceChildren(Action({ label: on ? 'Kuzatuvdan olish' : 'Kuzatuvga olish', busy: 'Soʻralmoqda…', variant: on ? 'tonal' : 'primary', run: async () => {
    const r = await api.watch(tin, !on, { signal })
    if (r.status === 'queued' || r.status === 'joined') follow(on ? 'off' : 'on')
    // sent to the admin: the button turns into the grey waiting one at once (it must not vanish, and must not be pressed again)
    if (r.status === 'pending') { host.replaceChildren(waiting('Admin tasdiqlashini kutmoqda', r.message)); return { message: r.message, keep: true } }
    return { message: r.message, again: ['full', 'too_many', 'not_linked', 'not_watched'].includes(r.status) }
  } }))
  draw()
  return host
}

/** what the app has sent for a company on the Telegram list: the bot scrapes NOTHING, so everything comes from the app's backup; says so when there is none yet */
function coverageHint(o) {
  if (!(o.bills + o.found + o.listed > 0)) return h('p', { class: 'muted small hint' }, 'Ilova bu kompaniya maʼlumotini hali oʻqimagan. Ilovada kompaniyani oching va toʻlovlar hamda sud roʻyxatlarini yuklang: ular zaxira orqali shu yerga keladi (botning oʻzi hech narsa oʻqimaydi).')
  return h('p', { class: 'muted small hint' }, `Ilovadan kelgan: toʻlovlar ${num(o.bills)} · sud roʻyxati ${num(o.listed)} · raqam boʻyicha topilgan ishlar ${num(o.found)}. Ilova yangisini oʻqisa, zaxira orqali shu yerga keladi.`)
}

/** the overview of a company known only from the orders: ONLY orders (live cases are the app's): how many, in which role (daʼvogar + javobgar [+ uchinchi shaxs] = the orders), in which courts and years */
function partyPane(o, signal) {
  const p = o.party
  const courts = Object.entries(o.courts).sort((a, b) => b[1] - a[1])
  return h('div', { class: 'stack' },
    Card({ title: 'Qarorlardagi oʻrni' }, Kv('Qarorlar', num(p.orders), { raw: true }), Kv('Daʼvogar', `${num(p.plaintiff)} ta qaror`, { raw: true }), Kv('Javobgar', `${num(p.defendant)} ta qaror`, { raw: true }), p.third > 0 && Kv('Uchinchi shaxs', `${num(p.third)} ta qaror`, { raw: true })),
    courts.length > 0 && Card({ title: 'Sud turlari boʻyicha qarorlar' }, Bars(courts.map(([k, v]) => ({ label: COURT[k] || k, value: v })), { format: num })),
    o.byYear.length > 0 && Card({ title: 'Qarorlar yil boʻyicha (ish roʻyxatga olingan yil)' }, Columns(o.byYear.map((y) => ({ label: y.year, a: y.cases })))),
    opponentCard(o.tin, signal),
    h('p', { class: 'muted small hint' }, 'Bu kompaniya kuzatuvda emas: bu yerda faqat eʼlon qilingan qarorlar hisoblanadi.'))
}

export async function company(route, { signal }) {
  const { overview: o, watch } = await api.overview(route.key, { signal })
  const years = (o.years || []).slice().sort().reverse()
  const party = o.party || null // a company the backup does not scrape but the published orders name as a party: only its orders are known
  const tab = party ? 'orders' : route.tab || 'overview'
  const dates = party ? 'Qarorlardagi tomon (kuzatuvda emas)' : [o.firstAt ? `Birinchi yuklash ${dmy(o.firstAt)}` : '', o.refreshedAt ? `maʼlumot ${dmy(o.refreshedAt)} holatiga` : ''].filter(Boolean).join(' · ') || 'Zaxiradagi kompaniya'
  // a tab switch redraws ONLY the pane under the tabs (the header, the figures and the overview data stay; the old pane's requests are cancelled), not the whole screen
  // only the parts this person may open (the server refuses the rest anyway)
  const tabList = [{ value: 'overview', label: 'Umumiy' }, { value: 'cases', label: 'Ishlar', need: 'cases' }, { value: 'bills', label: 'Toʻlovlar', need: 'bills' }, { value: 'orders', label: 'Qarorlar', need: 'orders' }, { value: 'hearings', label: 'Majlislar', need: 'hearings' }].filter((t) => (!party || t.value === 'overview' || t.value === 'orders') && (!t.need || can(t.need)))
  const billYears = o.byYear.filter((y) => y.bills > 0).map((y) => ({ year: y.year, bills: y.bills })).sort((a, b) => b.year - a.year)
  const tabsHost = h('div', {})
  const paneHost = h('div', {})
  let shown = tab
  let ctl = null
  const draw = (t, r) => {
    ctl?.abort()
    ctl = new AbortController()
    const mine = ctl
    signal.addEventListener('abort', () => mine.abort(), { once: true })
    const s = mine.signal
    paneHost.replaceChildren(t === 'overview' ? (party ? partyPane(o, s) : overviewPane(o, years, s)) : t === 'cases' ? casesPane(o.tin, r, s) : t === 'orders' ? ordersPane(o.tin, r, s) : t === 'hearings' ? hearingsPane(o.tin, r, s) : billsPane(o.tin, billYears, r, s))
  }
  const drawTabs = () => tabsHost.replaceChildren(Tabs(tabList, shown, (v) => {
    if (v === shown) return
    shown = v
    const r = { name: 'company', key: o.tin, tab: v }
    remember(r)
    drawTabs()
    draw(v, r)
  }))
  drawTabs()
  draw(tab, route)
  return h('div', { class: 'screen stack' },
    TopBar(),
    Hero({ caption: o.name ? `Kompaniya · STIR ${o.tin}` : 'Kompaniya · STIR', id: companyTitle(o), line: dates, name: !!o.name, aside: CopyButton(o.tin, 'STIR raqamini') }),
    // «Kuzatuvga olish» goes to the ADMIN first; only when he approves is the app asked to put the company on its «Telegram orqali kuzatilayotgan» list (it scrapes nothing by itself).
    // «Kuzatuvdan olish» (the person who asked, or the admin) goes straight to the app.
    can('ask') && watchControl(o.tin, watch, signal),
    !party && watch?.state === 'on' && coverageHint(o),
    Stats(...(party ? [[o.party.orders, 'qaror'], [o.party.plaintiff, 'daʼvogar'], [o.party.defendant, 'javobgar']] : [[o.cases, 'ish'], [o.bills, 'toʻlov']]).map(([n, word]) => { const [v, unit] = compact(n); return [v, unit ? `${unit} ${word}` : word] }), ...(party ? [] : [[String(o.byYear.length), 'yil']])),
    tabsHost, paneHost)
}
