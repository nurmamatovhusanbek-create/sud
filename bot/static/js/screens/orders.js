// The «Qarorlar» tab: every court order the backup knows (found by the app on public.sud.uz), newest case first, narrowed by text, by what was downloaded, by court,
// by result and by the case's year. A row opens the order's own screen (send to chat / ask for the download). Also the row and the pane the case and company screens reuse.
import { h } from '../ui/h.js'
import { Chips, Empty, ErrorBox, Field, FilterToggle, Pager, Picker, Row, Select, Skeletons } from '../ui/components.js'
import { api } from '../core/api.js'
import { go, remember } from '../core/router.js'
import { num } from '../core/format.js'
import { d } from '../core/text.js'
import { pageSize, setPageSize } from '../core/page-size.js'
import { Action, COURT } from './common.js'
import { can } from '../core/me.js'

const debounce = (fn, ms = 300) => { let t = 0; return (v) => { clearTimeout(t); t = setTimeout(() => fn(v), ms) } }

/** «Daʼvogar: ANOR BANK AJ · Javobgar: …» in Latin: the first two parties of the order's case, when the app has looked at it */
export const partiesText = (o) => (o.parties || []).slice(0, 2).map((p) => `${p.roleWord}: ${d(p.name)}`).join(' · ') // the STIR is on the order's own screen: a list line holds both parties instead

/** one order as a list row; `withCase` puts the case number first (lists across cases), otherwise the instance is the title (inside one case) */
export function orderRow(o, { withCase = true } = {}) {
  // downloaded or not is a small round mark on the icon (a tick / a down arrow), not a word or a pill: a pill takes a third of a narrow phone's row and wraps everything else
  // the result is ONE word per outcome («Rad etildi» whatever the spelling) in plain text: the colour is for the order's own screen, not for the list
  const sub = [withCase ? o.instanceWord : '', o.resultWord, o.saved ? o.sizeLabel : ''].filter(Boolean).join(' · ')
  return Row({
    icon: 'order', plain: !withCase, badge: o.saved ? { icon: 'check', tone: 'good', label: 'Yuklangan' } : { icon: 'download', tone: 'mute', label: 'Yuklanmagan' }, title: withCase ? o.caseNumber : o.instanceWord,
    sub, sub2: partiesText(o) || d(o.court) || undefined,
    onOpen: () => go({ name: 'order', key: o.pdfId, case: o.caseNumber }),
  })
}

/** the company's name for a card: Latin, short; its STIR when the backup does not know the name */
const companyName = (c) => d(c.name) || c.tin

/**
 * `opts.tin`: ONE company's orders (the company screen's «Qarorlar» tab): the same filters, counts and pages, no company bar. `opts.where`: the route this lives in
 * (the home tab by default), so a filter or a page turn is remembered in the right place.
 */
export function ordersTab(route, { signal }, opts = {}) {
  const where = opts.where || { name: 'home', tab: 'orders' }
  const st = { q: route.q || '', tin: opts.tin ?? (route.tin || ''), saved: route.saved || '', court: route.court || '', instance: route.instance || '', result: route.result || '', year: route.year || '', courtName: route.courtName || '', category: route.category || '', judge: route.judge || '', party: route.party || '' }
  const cardsHost = h('div', {})
  const fileHost = h('div', {}) // «Hammasi / Yuklangan / Yuklanmagan» with their counts: the most used filter is one tap, not behind the funnel
  const selectsHost = h('div', { class: 'hidden' })
  const resetHost = h('div', {})
  const results = h('div', { class: 'stack pager-anchor' })
  const keep = () => remember({ ...route, ...where, ...st, page })
  let page = Math.max(1, Number(route.page) || 1)
  let size = pageSize()

  // the drop-downs live behind the funnel button (open at once when one of them is already on); the number on the button says how many are
  const FACETS = ['instance', 'result', 'year', 'court', 'courtName', 'category', 'judge', 'party']
  const facetCount = () => FACETS.filter((k) => st[k] !== '').length
  let open = facetCount() > 0
  const toggle = FilterToggle({ onToggle: (o) => { open = o; selectsHost.classList.toggle('hidden', !open) } })
  const syncToggle = () => { toggle.set(facetCount(), open); selectsHost.classList.toggle('hidden', !open) }
  const any = () => Object.entries(st).some(([k, v]) => v !== '' && !(k === 'tin' && opts.tin)) // a company fixed by the screen is not a filter the person set
  const pick = (key, v) => { st[key] = v; page = 1; keep(); load(true) }
  const withCount = (label, n) => (n == null ? label : `${label} · ${num(n)}`)

  const drawFacets = (f) => {
    // the company choice: a bar with the current company and a list of all of them (full names, counts, a search when there are many)
    cardsHost.replaceChildren(!opts.tin && (f.companies.length > 1 || st.tin)
      ? Picker({ label: 'Kompaniya', value: st.tin, onPick: (v) => pick('tin', v),
        items: [{ value: '', title: 'Hammasi', big: num(f.allCompanies), sub: `${f.companies.length} kompaniya` },
          ...f.companies.map((c) => ({ value: c.tin, title: companyName(c), big: num(c.count), sub: `STIR ${c.tin}` }))] })
      : '')
    const one = (key, label, all, choices) => Select({ label, value: st[key], options: [{ value: "", label: all }, ...choices], onPick: (v) => pick(key, v) })
    selectsHost.replaceChildren(h('div', { class: 'filters-grid' },
      one('instance', 'Instansiya', 'Hammasi', f.instances.map((x) => ({ value: x.value, label: withCount(x.word, x.count) }))),
      one('result', 'Natija', 'Hammasi', f.results.map((x) => ({ value: x.value, label: withCount(x.word, x.count) }))),
      one('year', 'Yil', 'Hammasi', f.years.map((x) => ({ value: String(x.value), label: withCount(`20${x.value}`, x.count) }))),
      one('court', 'Sud turi', 'Hammasi', Object.entries(f.courts).map(([k, n]) => ({ value: k, label: withCount(COURT[k] || k, n) })))),
    // the named court, the category and the judge are long lists: a bar with the current choice and a list with a search field (like the company choice)
    // «Tomon»: the companies that are a party of the orders' cases (the app's «Tomonlar»): the name, its STIR under it; the value sent back is the STIR (else the name)
    ...[['courtName', 'Sud', f.courtNames], ['category', 'Kategoriya', f.categories], ['judge', 'Sudya', f.judges], ['party', 'Tomon', f.parties]]
      .filter(([key, , list]) => (list && list.length) || st[key])
      .map(([key, label, list]) => Picker({ label, value: st[key], searchAt: 6, searchPlaceholder: `${label} qidirish…`, onPick: (v) => pick(key, v),
        items: [{ value: '', title: 'Hammasi', big: '' }, ...(st[key] && !list.some((x) => x.value === st[key]) ? [{ value: st[key], title: d(st[key]), big: '0' }] : []),
          ...list.map((x) => ({ value: x.value, title: d(x.label ?? x.value), sub: x.tin ? `STIR ${x.tin}` : undefined, big: num(x.count) }))] })))
    syncToggle()
    resetHost.replaceChildren(any() ? h('button', { type: 'button', class: 'btn btn--small', on: { click: () => { for (const k of Object.keys(st)) if (!(k === 'tin' && opts.tin)) st[k] = ''; page = 1; field.input.value = ''; field.el.classList.remove('field--filled'); keep(); load(true) } } }, 'Filtrlarni tozalash') : '')
  }

  /** `facets`: the filters changed, so the drop-downs and company list are drawn again; a page turn only redraws the rows */
  async function load(facets) {
    results.replaceChildren(Skeletons(2))
    try {
      const { orders: r } = await api.orders({ ...st, offset: (page - 1) * size, limit: size }, { signal })
      const pages = Math.max(1, Math.ceil(r.total / size))
      if (page > pages) { page = pages; keep(); return load(facets) } // the list got shorter than the page asked for
      if (facets || !selectsHost.firstChild) drawFacets(r)
      fileHost.replaceChildren(Chips([{ value: '', label: "Hammasi" }, { value: '1', icon: 'check', label: `Yuklangan · ${num(r.saved)}` }, { value: '0', icon: 'download', label: `Yuklanmagan · ${num(r.unsaved)}` }], st.saved, (v) => pick('saved', v), { fill: true }))
      results.replaceChildren()
      if (!r.rows.length) { results.append(Empty(any() ? 'Bu filtr boʻyicha qaror yoʻq.' : 'Zaxirada qarorlar yoʻq. Ilovada ishning «Qarorlar» tugmasini bosib tekshiring, soʻng zaxira oling.')); return }
      const turn = (n) => { page = n; keep(); load(false); results.scrollIntoView({ block: 'start' }) }
      const resize = (n) => { size = n; setPageSize(n); page = 1; keep(); load(false) }
      const pager = (end = false) => Pager({ end, page, size, total: r.total, onPage: turn, onSize: resize })
      results.append(
        h('div', { class: 'section-label' }, `${num(r.total)} ta qaror`),
        pager(),
        h('div', { class: 'list' }, ...r.rows.map((o) => orderRow(o))),
        pager(true),
        // the whole filtered list (not this page) as a CSV file in the person's own chat; the same function as sending one PDF
        can('files') && Action({ label: 'CSV yuborish (botga)', busy: 'Fayl tayyorlanmoqda…', variant: 'tonal', run: async () => {
          const j = await api.ordersExport({ ...st }, { signal })
          return { message: j.total > j.rows ? `${num(j.rows)} ta qaror (jami ${num(j.total)}) botning chatiga yuborildi.` : `${num(j.rows)} ta qaror botning chatiga yuborildi: Telegramda botni oching.`, again: true }
        } }))
    } catch (e) {
      if (e?.name === 'AbortError') return
      results.replaceChildren(ErrorBox(e.message, () => load(facets)))
    }
  }

  const field = Field({ placeholder: 'Ish raqami, sud, tomon…', value: st.q, compact: true, onInput: debounce((v) => { st.q = v.trim(); page = 1; keep(); load(true) }) })
  load(true)
  return h('div', { class: 'stack' }, h('div', { class: 'filterrow' }, field.el, toggle), fileHost, cardsHost, selectsHost, resetHost, results)
}
