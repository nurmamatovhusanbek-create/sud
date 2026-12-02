// The «Kompaniyalar» tab: a card per company: its figures, when its data is from and how many hearings are coming. A search field (name or STIR) and pages of
// 10 / 30 / 50 / 100, because the list only grows.
import { h } from '../ui/h.js'
import { Empty, Field, Pager, Tabs } from '../ui/components.js'
import { icon } from '../ui/icons.js'
import { api } from '../core/api.js'
import { go, remember } from '../core/router.js'
import { dayDmy, dmy, num } from '../core/format.js'
import { d } from '../core/text.js'
import { pageSize, setPageSize } from '../core/page-size.js'
import { companyTitle } from './common.js'

const card = (c, hs) => {
  const hc = hs.find((x) => x.tin === c.tin)
  return h('button', { type: 'button', class: 'ccard', on: { click: () => go({ name: 'company', key: c.tin }) } },
    h('div', { class: 'split' }, h('span', { class: c.name ? 'ccard__name' : 'ccard__tin mono' }, companyTitle(c)), h('span', { class: 'row__chev' }, icon('chevron', 18))),
    c.name && h('div', { class: 'ccard__id mono muted' }, `STIR ${c.tin}`),
    h('div', { class: 'ccard__figs' },
      h('span', {}, h('b', { class: 'mono' }, num(c.found + c.listed)), ' ish'),
      h('span', {}, h('b', { class: 'mono' }, num(c.bills)), ' toʻlov'),
      h('span', {}, h('b', { class: 'mono' }, num(hc?.count || 0)), ' majlis (90 kun)')),
    h('div', { class: 'ccard__meta muted' },
      hc ? h('div', {}, `Birinchi majlis: ${dayDmy(hc.nextDay)} ${hc.nextTime || ''}`.trim()) : null,
      h('div', {}, c.refreshedAt ? `Maʼlumot ${dmy(c.refreshedAt)} holatiga` : '')))
}

/** a card each for `cs`, searched and paged here. `seg` = which section (kept in the route), `empty` = what an empty section says, `note` = a line above the list (or null) */
async function listPane(route, { signal }, { seg, cs, empty, note }) {
  // the hearings are a nice-to-have: a failure here must not hide the companies
  const hs = await api.hearings({ days: 90, limit: 1 }, { signal }).then((r) => r.page.companies).catch((e) => { if (e?.name === 'AbortError') throw e; return [] })
  if (!cs.length) return h('div', { class: 'stack' }, note, Empty(empty))
  const st = { q: route.q || '' }
  let page = Math.max(1, Number(route.page) || 1)
  let size = pageSize()
  const host = h('div', { class: 'stack pager-anchor' })
  const keep = () => remember({ ...route, name: 'home', tab: 'companies', seg, q: st.q, page })
  // the search matches the name (in Latin, whatever script the court used) and the STIR
  const hay = new Map(cs.map((c) => [c.tin, `${d(c.name)} ${c.tin}`.toLowerCase()]))
  const draw = () => {
    const q = d(st.q).trim().toLowerCase()
    const shown = q ? cs.filter((c) => hay.get(c.tin).includes(q)) : cs
    const pages = Math.max(1, Math.ceil(shown.length / size))
    if (page > pages) page = pages
    host.replaceChildren()
    if (!shown.length) { host.append(Empty('Bunday kompaniya topilmadi.')); return }
    const turn = (n) => { page = n; keep(); draw(); host.scrollIntoView({ block: 'start' }) }
    const resize = (n) => { size = n; setPageSize(n); page = 1; keep(); draw() }
    const pager = (end = false) => Pager({ end, page, size, total: shown.length, onPage: turn, onSize: resize })
    host.append(h('div', { class: 'section-label' }, q ? `${num(shown.length)} / ${num(cs.length)} kompaniya` : `${num(cs.length)} ta kompaniya`), pager(),
      h('div', { class: 'ccards' }, ...shown.slice((page - 1) * size, page * size).map((c) => card(c, hs))), pager(true))
  }
  const field = Field({ placeholder: 'Kompaniya nomi yoki STIR…', value: st.q, compact: true, onInput: (v) => { st.q = v.trim(); page = 1; keep(); draw() } })
  draw()
  return h('div', { class: 'stack' }, note, field.el, host)
}

/**
 * The two lists the app's data makes: `watched` = exactly the companies on the app's «Telegram orqali kuzatilayotgan» list; `base` = every other company the app has scraped
 * (still searchable and openable, with «Kuzatuvga olish» on its screen). `heard` false = the app has not said its list since the bot started (it is off): the first one may be incomplete.
 */
function split(j) {
  const all = j.companies || []
  const on = new Set(j.watched || [])
  return { watched: all.filter((c) => on.has(c.tin)), base: all.filter((c) => !on.has(c.tin)), heard: j.watchHeard !== false }
}

const partyCard = (c) => h('button', { type: 'button', class: 'ccard', on: { click: () => go({ name: 'company', key: c.tin }) } },
  h('div', { class: 'split' }, h('span', { class: c.name ? 'ccard__name' : 'ccard__tin mono' }, companyTitle(c)), h('span', { class: 'row__chev' }, icon('chevron', 18))),
  c.name && h('div', { class: 'ccard__id mono muted' }, `STIR ${c.tin}`),
  h('div', { class: 'ccard__figs' },
    h('span', {}, h('b', { class: 'mono' }, num(c.orders)), ' qaror'),
    h('span', {}, h('b', { class: 'mono' }, num(c.plaintiff)), ' daʼvogar'),
    h('span', {}, h('b', { class: 'mono' }, num(c.defendant)), ' javobgar'),
    c.third > 0 && h('span', {}, h('b', { class: 'mono' }, num(c.third)), ' uchinchi')))

/** the companies the published orders name as a party (the app's «Tomonlar») that the backup does not scrape: searched on the server (there can be thousands), paged here */
async function partyPane(route, { signal }) {
  const st = { q: route.q || '' }
  let page = Math.max(1, Number(route.page) || 1)
  let size = pageSize()
  const host = h('div', { class: 'stack pager-anchor' })
  const keep = () => remember({ ...route, name: 'home', tab: 'companies', seg: 'party', q: st.q, page })
  let seq = 0
  const draw = async () => {
    const mine = ++seq
    const r = await api.partyCompanies({ q: st.q, offset: (page - 1) * size, limit: size }, { signal }).catch((e) => { if (e?.name === 'AbortError') throw e; return null })
    if (mine !== seq) return
    host.replaceChildren()
    if (!r) { host.append(Empty('Roʻyxatni olib boʻlmadi: qayta urinib koʻring.')); return }
    if (!r.total) { host.append(Empty(st.q ? 'Bunday kompaniya topilmadi.' : 'Qarorlardagi tomonlar hali aniqlanmagan: ilovada Qarorlar › «Tomonlar» ni ishga tushiring.')); return }
    const pages = Math.max(1, Math.ceil(r.total / size))
    if (page > pages) { page = pages; return draw() }
    const turn = (n) => { page = n; keep(); void draw(); host.scrollIntoView({ block: 'start' }) }
    const resize = (n) => { size = n; setPageSize(n); page = 1; keep(); void draw() }
    const pager = (end = false) => Pager({ end, page, size, total: r.total, onPage: turn, onSize: resize })
    host.append(h('div', { class: 'section-label' }, `${num(r.total)} ta kompaniya`), pager(), h('div', { class: 'ccards' }, ...r.rows.map(partyCard)), pager(true))
  }
  const field = Field({ placeholder: 'Kompaniya nomi yoki STIR…', value: st.q, compact: true, onInput: (v) => { st.q = v.trim(); page = 1; keep(); void draw() } })
  await draw()
  return h('div', { class: 'stack' }, field.el, host)
}

const SEGS = ['watched', 'base', 'party']

/** the «Kompaniyalar» tab: the watched companies (the app's Telegram list), the ones the app only holds data for, and the companies the orders name as a party (so the bot can help with ANY company in a court order) */
export async function companiesTab(route, ctx) {
  let seg = SEGS.includes(route.seg) ? route.seg : 'watched'
  const tabsHost = h('div', {})
  const paneHost = h('div', {})
  const data = await api.companies(ctx).then(split).catch((e) => { if (e?.name === 'AbortError') throw e; return null })
  const label = (text, n) => (n == null ? text : `${text} · ${num(n)}`)
  const show = async () => {
    tabsHost.replaceChildren(Tabs([{ value: 'watched', label: label('Kuzatuvda', data?.watched.length) }, { value: 'base', label: label('Bazadagilar', data?.base.length) }, { value: 'party', label: 'Tomonlar' }], seg, (v) => { if (v === seg) return; seg = v; remember({ ...route, name: 'home', tab: 'companies', seg: v, q: '', page: 1 }); void show() }))
    paneHost.replaceChildren(h('div', { class: 'muted small' }, 'Yuklanmoqda…'))
    // a section keeps its search and page only when it is the one the route names
    const r = route.seg === seg || (!route.seg && seg === 'watched') ? route : { ...route, q: '', page: 1 }
    let pane
    if (seg === 'party') pane = await partyPane(r, ctx)
    else if (!data) pane = h('div', { class: 'stack' }, Empty('Roʻyxatni olib boʻlmadi: qayta urinib koʻring.'))
    else if (seg === 'watched') {
      const note = data.heard ? null : h('p', { class: 'muted small hint' }, 'Ilova hali ulanmagan: Telegram orqali kuzatilayotganlar roʻyxati ilova yoqilgach yangilanadi.')
      pane = await listPane(r, ctx, { seg, cs: data.watched, note, empty: 'Telegram orqali kuzatilayotgan kompaniya yoʻq. Kompaniya ekranidagi «Kuzatuvga olish» tugmasi uni shu yerga qoʻshadi (admin tasdiqlagach).' })
    } else pane = await listPane(r, ctx, { seg, cs: data.base, note: null, empty: 'Ilova oʻqigan boshqa kompaniya yoʻq.' })
    paneHost.replaceChildren(pane)
  }
  await show()
  return h('div', { class: 'stack' }, tabsHost, paneHost)
}
