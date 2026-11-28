// A short message at the bottom of the page (an action failed, something was saved). One at a time; it goes away by itself. No inline styles: a class only.
import { h } from './h.js'

let node = null
let timer = 0

export function toast(text, ms = 3200) {
  node?.remove()
  clearTimeout(timer)
  node = h('div', { class: 'toast', role: 'status' }, text)
  document.body.append(node)
  timer = setTimeout(() => { node?.remove(); node = null }, ms)
}
