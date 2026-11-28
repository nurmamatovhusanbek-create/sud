// «Bosh»: the home dashboard. A greeting, the figures that matter today (each opens its list), the next hearings, shortcuts and the state of the backup.
// Every block asks only for what the person may open; a block whose call fails is left out (a dashboard is never an error page).
import { h } from '../ui/h.js'
import { List } from '../ui/components.js'
import { icon } from '../ui/icons.js'
import { api } from '../core/api.js'
import { can, isAdmin, me } from '../core/me.js'
import { go } from '../core/router.js'
import { dayDmy, num, todayKey } from '../core/format.js'
import { backupLine, setHint } from '../shell.js'
import { item } from './hearings.js'

const first = (name) => (name || '').split(/\s+/)[0] || ''
const quiet = (signal) => (e) => { if (e?.name === 'AbortError') throw e; return null }

function kpi({ ic, tone, num: n, label, sub, onOpen }) {
  return h('button', { type: 'button', class: 'kpi', on: { click: onOpen } },
    h('span', { class: `chipico${tone ? ` chipico--${tone}` : ''}` }, icon(ic, 20)),
    h('span', { class: 'kpi__text' },
      h('span', { class: 'kpi__num' }, n),
      h('span', { class: 'kpi__label' }, label),
      sub && h('span', { class: 'kpi__sub' }, sub)))
}

const action = (ic, label, onOpen) => h('button', { type: 'button', class: 'action', on: { click: onOpen } }, h('span', { class: 'chipico' }, icon(ic, 22)), label)

export async function overviewTab(route, { signal }) {
  const [hear, ord, comp] = await Promise.all([
    can('hearings') ? api.hearings({ days: 7, limit: 5 }, { signal }).then((r) => r.page).catch(quiet(signal)) : null,
    can('orders') ? api.orders({ limit: 1 }, { signal }).then((r) => r.orders).catch(quiet(signal)) : null,
    can('companies') || can('bills') ? api.companies({ signal }).catch(quiet(signal)) : null,
  ])
  if (comp?.info) setHint(comp.info)
  const cs = comp?.companies || []
  const tiles = []
  if (hear) {
    tiles.push(kpi({ ic: 'calendar', num: num(hear.ranges?.[1] ?? 0), label: 'Majlis bugun', onOpen: () => go({ name: 'home', tab: 'hearings', days: 1 }) }))
    tiles.push(kpi({ ic: 'calendar', num: num(hear.ranges?.[7] ?? 0), label: 'Majlis 7 kun ichida', onOpen: () => go({ name: 'home', tab: 'hearings', days: 7 }) }))
  }
  if (ord) tiles.push(kpi({ ic: 'order', tone: ord.unsaved > 0 ? 'bad' : 'good', num: num(ord.unsaved), label: 'Yuklanmagan qarorlar', sub: `jami ${num(ord.total)} · yuklangan ${num(ord.saved)}`, onOpen: () => go({ name: 'home', tab: 'orders', saved: '0' }) }))
  if (can('bills') && cs.length) tiles.push(kpi({ ic: 'bill', num: num(cs.reduce((a, c) => a + (c.bills || 0), 0)), label: 'Toʻlovlar', sub: 'kvitansiyalar', onOpen: () => go({ name: 'home', tab: 'bills' }) }))
  if (can('companies') && cs.length) tiles.push(kpi({ ic: 'company', num: num(cs.length), label: 'Kompaniyalar', sub: `${num(cs.reduce((a, c) => a + (c.found || 0) + (c.listed || 0), 0))} ish`, onOpen: () => go({ name: 'home', tab: 'companies' }) }))

  const m = me()
  const out = h('div', { class: 'stack' })
  out.append(h('section', { class: 'welcome' },
    h('p', { class: 'welcome__hi' }, first(m?.name) ? `Salom, ${first(m.name)}` : 'Salom'),
    h('p', { class: 'welcome__date' }, `Bugun ${dayDmy(todayKey())}`)))
  if (tiles.length) out.append(h('div', { class: 'kpis' }, ...tiles))
  out.append(h('div', { class: 'actions' },
    action('search', 'Qidirish', () => go({ name: 'search', q: '' })),
    can('bills') ? action('bill', 'Toʻlovlar', () => go({ name: 'home', tab: 'bills' })) : null,
    can('remind') ? action('bell', 'Eslatmalar', () => go({ name: 'home', tab: 'account' })) : null,
    isAdmin() ? action('shield', 'Admin', () => go({ name: 'admin' })) : action('gear', 'Boshqaruv', () => go({ name: 'home', tab: 'account' }))))
  if (hear && hear.rows.length) {
    out.append(h('div', { class: 'sechead' }, h('h2', { class: 'sechead__title' }, 'Yaqin majlislar'), h('button', { type: 'button', class: 'sechead__act', on: { click: () => go({ name: 'home', tab: 'hearings' }) } }, 'Hammasi')),
      List(...hear.rows.map(item)))
  } else if (hear) {
    out.append(h('div', { class: 'sechead' }, h('h2', { class: 'sechead__title' }, 'Yaqin majlislar')), h('div', { class: 'empty' }, 'Keyingi 7 kunda majlis yoʻq.'))
  }
  const line = backupLine()
  if (line) out.append(h('p', { class: 'muted small overview__foot' }, line))
  return out
}
