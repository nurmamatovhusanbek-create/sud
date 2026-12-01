// NAVIGATION. (Styles: css/components/nav.css.)
import { h } from '../h.js'
import { icon } from '../icons.js'

/**
 * the bottom bar: [{ value, label, icon }] → nodes; the current one is marked. `fab` ({ icon, label, onClick }) is the bar's ONE main action, a bold tilted tile in the
 * middle (the design system's bottom menu: two tabs, the action, two tabs).
 */
export function TabBar(items, value, onPick, fab) {
  const tabs = items.map((i) =>
    h('button', { type: 'button', class: 'tabbar__item', 'aria-current': i.value === value ? 'page' : undefined, on: { click: () => onPick(i.value) } },
      icon(i.icon, 26), h('span', {}, i.label)))
  if (!fab) return tabs
  const mid = Math.ceil(tabs.length / 2)
  return [...tabs.slice(0, mid), h('button', { type: 'button', class: 'tabbar__fab', 'aria-label': fab.label, on: { click: fab.onClick } }, icon(fab.icon, 28)), ...tabs.slice(mid)]
}
