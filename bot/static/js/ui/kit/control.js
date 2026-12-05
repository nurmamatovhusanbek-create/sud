// CONTROLS. (Styles: css/components/control.css, choice.css.)
import { h } from '../h.js'
import { icon } from '../icons.js'

export const Button = ({ label, onClick, variant, size, block, disabled, class: extra }) =>
  h('button', { type: 'button', disabled: disabled === true, class: ['btn', variant && `btn--${variant}`, size && `btn--${size}`, block && 'btn--block', extra].filter(Boolean).join(' '), on: { click: onClick } }, label)

/** a square button with one icon (an `aria-label` names it for a screen reader) */
export const IconButton = ({ name, label, onClick }) =>
  h('button', { type: 'button', class: 'iconbtn', 'aria-label': label, on: { click: onClick } }, icon(name, 20))

/** `fill`: the chips share each row's width equally (a short row of filters reads as a tidy strip, not ragged pills) */
export function Chips(options, value, onPick, { fill = false } = {}) {
  return h('div', { class: fill ? 'chips chips--fill' : 'chips' }, ...options.map((o) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(o.value === value), on: { click: () => onPick(o.value) } }, o.icon && icon(o.icon, 14), o.label)))
}

export function Tabs(options, value, onPick) {
  return h('div', { class: 'tabs', role: 'tablist' }, ...options.map((o) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(o.value === value), on: { click: () => onPick(o.value) } }, o.label)))
}

/** a search/filter field with a clear button; returns { el, input } so the caller keeps focus while the list under it is redrawn */
export function Field({ placeholder, value = '', onInput, compact }) {
  const input = h('input', { type: 'text', value, placeholder, autocomplete: 'off', autocapitalize: 'off', spellcheck: false, inputMode: 'search', enterKeyHint: 'search' })
  const wrap = h('label', { class: `field${compact ? ' field--compact' : ''}${value ? ' field--filled' : ''}` }, icon('search', 18), input,
    h('button', { type: 'button', class: 'field__clear', 'aria-label': 'Tozalash', on: { click: () => { input.value = ''; wrap.classList.remove('field--filled'); onInput(''); input.focus() } } }, icon('close', 16)))
  input.addEventListener('input', () => { wrap.classList.toggle('field--filled', input.value !== ''); onInput(input.value) })
  return { el: wrap, input }
}

/** cards to choose one from (swipe sideways): [{ value, title, big, sub }]; the chosen card is filled */
export function CardRow(items, value, onPick) {
  return h('div', { class: 'cardrow', role: 'group' }, ...items.map((i) =>
    h('button', { type: 'button', class: 'mcard', 'aria-pressed': String(i.value === value), on: { click: () => onPick(i.value) } },
      h('span', { class: 'mcard__title mono' }, i.title),
      h('span', { class: 'mcard__big mono' }, i.big),
      i.sub && h('span', { class: 'mcard__sub' }, i.sub))))
}

/**
 * a labelled drop-down: `options` = [{ value, label }], `value` the chosen one ('' = «all»); it is marked when something other than «all» is chosen.
 * Returns the element; `el.select` is the <select> (so a screen can set it back).
 */
export function Select({ label, options, value, onPick }) {
  const sel = h('select', { 'aria-label': label, on: { change: () => { box.classList.toggle('select--active', sel.value !== ''); onPick(sel.value) } } },
    ...options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)))
  const box = h('label', { class: `select${value !== '' && value != null ? ' select--active' : ''}` }, h('span', { class: 'select__label' }, label), h('span', { class: 'select__box' }, sel, icon('chevron', 16)))
  box.select = sel
  return box
}

/**
 * A CHOICE LIST for «which company?»: one bar showing the current choice (its name in full, its count); a tap opens a vertical list of rows, each with the full
 * name (up to two lines), a small line under it and the count at the right, and a search field when there are many. No sideways scrolling, nothing cut off.
 * `items` = [{ value, title, sub?, big }]; the first one is usually «Hammasi». A choice closes the list and calls `onPick(value)`.
 */
export function Picker({ label, items, value, onPick, searchAt = 7, searchPlaceholder = 'Kompaniya qidirish…' }) {
  const cur = items.find((i) => i.value === value) || items[0]
  const box = h('div', { class: 'picker' })
  const curEl = h('span', { class: 'picker__cur' }, cur.title)
  const curNum = h('span', { class: 'picker__num mono' }, cur.big)
  const head = h('button', { type: 'button', class: 'picker__head', 'aria-expanded': 'false', on: { click: () => toggle() } },
    h('span', { class: 'picker__label' }, label), curEl, curNum, icon('chevron', 16))
  // the bar and the marked row follow a choice by themselves (a screen that keeps this Picker, not drawing it again, still shows the right company)
  const choose = (i) => { curEl.textContent = i.title; curNum.textContent = i.big; for (const r of rows) r.el.setAttribute('aria-pressed', String(r.i === i)) }
  const rows = items.map((i) => ({ i, el: h('button', { type: 'button', class: 'picker__row', 'aria-pressed': String(i.value === value), on: { click: () => { toggle(false); choose(i); onPick(i.value) } } },
    h('span', { class: 'picker__main' }, h('span', { class: 'picker__title' }, i.title), i.sub && h('span', { class: 'picker__sub' }, i.sub)),
    h('span', { class: 'picker__num mono' }, i.big)) }))
  const search = items.length >= searchAt
    ? Field({ placeholder: searchPlaceholder, compact: true, onInput: (v) => { const q = v.trim().toLowerCase(); for (const r of rows) r.el.classList.toggle('hidden', !!q && !`${r.i.title} ${r.i.sub || ''}`.toLowerCase().includes(q)) } })
    : null
  const list = h('div', { class: 'picker__list hidden' }, search && search.el, h('div', { class: 'picker__rows' }, ...rows.map((r) => r.el)))
  function toggle(force) {
    const open = force ?? list.classList.contains('hidden')
    list.classList.toggle('hidden', !open)
    box.classList.toggle('picker--open', open)
    head.setAttribute('aria-expanded', String(open))
    if (open && search) search.input.focus()
  }
  box.append(head, list)
  return box
}

/**
 * A SWITCH ROW: a label and a hint at the left, an on/off switch at the right; the whole row is the button. `onChange(next)` may return a promise: the row shows
 * the new state at once and goes back when the call fails (it rejects), so a person never sees a state the server did not take.
 */
export function Switch({ label, hint, checked, onChange, disabled }) {
  const row = h('button', { type: 'button', role: 'switch', class: 'switch', 'aria-checked': String(!!checked), disabled: !!disabled, on: { click: async () => {
    const next = row.getAttribute('aria-checked') !== 'true'
    row.setAttribute('aria-checked', String(next))
    row.disabled = true
    try { await onChange(next) } catch { row.setAttribute('aria-checked', String(!next)) } finally { row.disabled = !!disabled }
  } } },
  h('span', { class: 'switch__text' }, h('span', { class: 'switch__label' }, label), hint && h('span', { class: 'switch__hint' }, hint)),
  h('span', { class: 'switch__track', 'aria-hidden': 'true' }, h('span', { class: 'switch__knob' })))
  return row
}

/**
 * The FILTER BUTTON beside a search field: a funnel with a count of the filters that are on. A tap opens or closes the panel of drop-downs (`onToggle(open)`);
 * `set(count, open)` redraws the badge and the pressed state. Keeps a long list of filters from pushing the list itself off the screen.
 */
export function FilterToggle({ onToggle }) {
  const badge = h('span', { class: 'filterbtn__badge hidden' }, '0')
  const btn = h('button', { type: 'button', class: 'filterbtn', 'aria-label': 'Filtrlar', 'aria-expanded': 'false', on: { click: () => { const open = btn.getAttribute('aria-expanded') !== 'true'; btn.setAttribute('aria-expanded', String(open)); onToggle(open) } } }, icon('filter', 20), badge)
  btn.set = (count, open) => { badge.textContent = String(count); badge.classList.toggle('hidden', count === 0); if (open != null) btn.setAttribute('aria-expanded', String(open)) }
  return btn
}

/** a SEGMENTED control: `options` = [{ value, label }]; the chosen one is raised. For a short, exclusive choice (2–4 options) */
export function Segmented(options, value, onPick) {
  return h('div', { class: 'segmented', role: 'group' }, ...options.map((o) => h('button', { type: 'button', class: 'segmented__btn', 'aria-pressed': String(o.value === value), on: { click: () => onPick(o.value) } }, o.label)))
}
