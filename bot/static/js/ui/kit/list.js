// LIST AND ROW. (Styles: css/components/list.css.)
import { h } from '../h.js'
import { icon } from '../icons.js'
import { SIZES } from '../../core/page-size.js'
import { num } from '../../core/format.js'

/** a row: an icon, a title (mono), up to two sub lines (the second is clamped to two lines), a tag and a chevron; `plain` sets the title in the text font (words, not an identifier); `badge` = { icon, tone: 'good' | 'mute', label }: a small round mark on the corner of the icon (a state, drawn instead of a word) */
export const Row = ({ icon: ic, title, sub, sub2, tag, plain, badge, onOpen }) =>
  h('div', { class: 'row', role: 'button', tabindex: '0', on: { click: onOpen, keydown: (e) => { if (e.key === 'Enter') onOpen() } } },
    ic && h('span', { class: 'row__icon' }, icon(ic), badge && h('span', { class: `row__badge row__badge--${badge.tone}`, role: 'img', 'aria-label': badge.label, title: badge.label }, icon(badge.icon, 11))),
    h('div', { class: 'row__main' }, h('div', { class: plain ? 'row__title row__title--plain' : 'row__title' }, title), sub != null && h('div', { class: 'row__sub' }, sub), sub2 && h('div', { class: 'row__sub row__sub--clamp' }, sub2)),
    tag && h('span', { class: 'tag' }, tag),
    h('span', { class: 'row__chev' }, icon('chevron', 18)))

export const List = (...rows) => h('div', { class: 'list' }, ...rows)

/**
 * PAGINATION: «Sahifada [30 ▾]  ‹‹ ‹  3 / 12  › ››» and the range «61–90 / 357». `page` is 1-based; `onPage(n)` and `onSize(n)` redraw the list.
 * A list that fits one page at the smallest size shows only its range, once (above; `end: true` is the copy below the list, which then draws nothing, an empty fragment: a native append() would print «null»). Used above AND below a long list (the person never scrolls just to turn the page).
 */
export function Pager({ page, size, total, onPage, onSize, end = false }) {
  const pages = Math.max(1, Math.ceil(total / size))
  const from = total === 0 ? 0 : (page - 1) * size + 1
  const to = Math.min(total, page * size)
  const go = (n, label, text, off) => h('button', { type: 'button', class: 'pager__btn', 'aria-label': label, disabled: off, on: { click: () => onPage(n) } }, text)
  const sel = h('select', { class: 'pager__size', 'aria-label': 'Sahifadagi qatorlar soni', on: { change: () => onSize(Number(sel.value)) } },
    ...SIZES.map((n) => h('option', { value: String(n), selected: n === size }, String(n))))
  if (total <= SIZES[0]) return end ? document.createDocumentFragment() : h('div', { class: 'pager pager--min' }, h('span', { class: 'pager__range muted small' }, `${num(from)}–${num(to)} / ${num(total)}`))
  return h('div', { class: 'pager' },
    h('label', { class: 'pager__sizebox' }, h('span', { class: 'muted small' }, 'Sahifada'), h('span', { class: 'pager__selbox' }, sel, icon('chevron', 16))),
    h('span', { class: 'pager__range muted small' }, `${num(from)}–${num(to)} / ${num(total)}`),
    h('span', { class: 'pager__nav' },
      go(1, 'Birinchi sahifa', icon('first', 18), page <= 1),
      go(page - 1, 'Oldingi sahifa', icon('back', 18), page <= 1),
      h('span', { class: 'pager__page mono' }, `${num(page)} / ${num(pages)}`),
      go(page + 1, 'Keyingi sahifa', icon('chevron', 18), page >= pages),
      go(pages, 'Oxirgi sahifa', icon('last', 18), page >= pages)))
}
