// «Bildirishnomalar»: what happened to the person (the admin approved a request, a company was taken off the watch list, a refresh finished…). At most five, the newest first.
// One tick = not read yet; when the list has been on the screen for a moment the page tells the bot, and the ticks turn into two (read).
import { h } from '../ui/h.js'
import { Empty } from '../ui/components.js'
import { icon } from '../ui/icons.js'
import { api } from '../core/api.js'
import { go } from '../core/router.js'
import { dmyTime } from '../core/format.js'
import { setUnread } from '../core/notices.js'

/** the little picture and its tone for what happened */
const KINDS = {
  watch_request: ['user', 'info'],
  watch_approved: ['check', 'ok'],
  watch_rejected: ['close', 'bad'],
  watch_removed: ['company', 'info'],
  watch_failed: ['close', 'bad'],
  refresh_done: ['refresh', 'ok'],
  refresh_failed: ['refresh', 'bad'],
  order_done: ['download', 'ok'],
  order_failed: ['download', 'bad'],
  access_granted: ['shield', 'ok'],
  access_rejected: ['lock', 'bad'],
}
/** how long the list is on the screen before it counts as seen */
const SEEN_AFTER_MS = 1500

const ticks = (read) => h('span', { class: `ticks${read ? ' ticks--read' : ''}`, role: 'img', 'aria-label': read ? 'Oʻqilgan' : 'Oʻqilmagan' }, icon(read ? 'checks' : 'check', 16))

function row(n) {
  const [pic, tone] = KINDS[n.kind] || ['bell', 'info']
  const meta = h('div', { class: 'notice__meta muted small' }, h('span', {}, dmyTime(n.at)), ticks(n.read))
  const body = [
    h('span', { class: `row__icon notice__icon notice__icon--${tone}` }, icon(pic, 20)),
    h('div', { class: 'row__main' }, h('div', { class: 'row__title row__title--plain' }, n.text), meta),
    n.tin ? h('span', { class: 'row__chev' }, icon('chevron', 18)) : null,
  ]
  const attrs = { class: `row notice${n.read ? '' : ' notice--unread'}`, 'data-id': String(n.id) }
  // a request waiting for the admin opens the admin's inbox (where he answers all of them); anything else about a company opens the company
  const open = n.kind === 'watch_request' ? () => go({ name: 'admin' }) : () => go({ name: 'company', key: n.tin })
  return n.tin
    ? h('button', { type: 'button', ...attrs, on: { click: open } }, ...body)
    : h('div', attrs, ...body)
}

export async function noticesTab({ signal } = {}) {
  const j = await api.notices({ signal })
  const list = j.notices || []
  setUnread(j.unread) // the bell agrees with what the list says
  if (!list.length) return h('div', { class: 'stack' }, Empty('Hozircha bildirishnoma yoʻq.'), h('p', { class: 'muted small' }, 'Bu yerda oxirgi 5 ta xabar turadi: soʻrovingiz tasdiqlandi, kompaniya kuzatuvdan olindi va shu kabilar.'))
  const host = h('div', { class: 'list' }, ...list.map(row))
  if (list.some((n) => !n.read)) {
    const upto = Math.max(...list.map((n) => n.id))
    setTimeout(async () => {
      if (!host.isConnected) return // the person left before it counted as seen
      try {
        const r = await api.readNotices(upto)
        setUnread(r.unread)
        // the ticks turn into two for what was read; one that arrived meanwhile keeps its one tick (the next look shows it)
        const read = new Set((r.notices || []).filter((n) => n.read).map((n) => String(n.id)))
        for (const el of host.querySelectorAll('.notice')) {
          if (!read.has(el.dataset.id)) continue
          el.classList.remove('notice--unread')
          el.querySelector('.ticks')?.replaceWith(ticks(true))
        }
      } catch { /* the ticks stay single; the next visit tries again */ }
    }, SEEN_AFTER_MS)
  }
  return h('div', { class: 'stack' }, host, h('p', { class: 'muted small' }, 'Oxirgi 5 ta bildirishnoma saqlanadi, eskilari oʻchib ketadi.'))
}
