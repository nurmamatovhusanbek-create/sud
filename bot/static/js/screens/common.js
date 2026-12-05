// Pieces several screens share.
import { h } from '../ui/h.js'
import { d } from '../core/text.js'
import { can } from '../core/me.js'
import { icon } from '../ui/icons.js'
import { Button } from '../ui/components.js'

export const COURT = { civil: 'Fuqarolik', economic: 'Iqtisodiy', administrative: 'Maʼmuriy', criminal: 'Jinoyat' }
export const courtName = (c) => COURT[c] || c || '—'

/** the actions at the top of a detail screen (the back arrow is the shell's); nothing is drawn when there are none */
export function TopBar(...extra) {
  const acts = extra.filter(Boolean)
  return acts.length ? h('div', { class: 'screen__top screen__top--end' }, ...acts) : null
}

export const STAGE = { first: '1-instansiya', appeal: 'Apellyatsiya', cassation: 'Kassatsiya', inspection: 'Taftish' }

/** every tab of the home screen (the bottom bar) and the function that opens it; the last one («Boshqaruv») is for everybody */
export const ALL_TABS = [
  { value: 'overview', label: 'Bosh', title: 'Bosh sahifa', icon: 'home', needs: '' },
  { value: 'hearings', label: 'Majlislar', icon: 'calendar', needs: 'hearings' },
  { value: 'bills', label: 'Toʻlovlar', icon: 'bill', needs: 'bills', bar: false },
  { value: 'orders', label: 'Qarorlar', icon: 'order', needs: 'orders' },
  { value: 'companies', label: 'Kompaniya', title: 'Kompaniyalar', icon: 'company', needs: 'companies' },
  { value: 'notices', label: 'Bildirishnomalar', icon: 'bell', needs: '', bar: false },
  { value: 'account', label: 'Boshqaruv', icon: 'gear', needs: '', bar: false },
]
/** the tabs this person may open */
export const tabsFor = () => ALL_TABS.filter((t) => t.bar !== false && (!t.needs || can(t.needs)))
/** any tab this person may open, in the bar or not («Toʻlovlar» is opened from Bosh and from a company) */
export const openableTab = (value) => ALL_TABS.find((t) => t.value === value && (!t.needs || can(t.needs)))

/** a company's name in Latin, or its STIR when the backup does not know the name */
export const companyTitle = (c) => d(c?.name) || c?.tin || ''

/** the company's side of a case */
export const ROLE = { plaintiff: 'Daʼvogar', defendant: 'Javobgar' }

/**
 * A copy icon for a number on a detail screen: one press copies `text`; the icon turns into two ticks for five seconds and then is the copy icon again. When copying is not
 * allowed here (some Telegram clients) nothing is copied, so no tick is shown. One piece for the case, the order, the bill and the company screens.
 */
export function CopyButton(text, what) {
  const label = `${what} nusxalash`
  const b = h('button', { type: 'button', class: 'iconbtn copybtn', 'aria-label': label }, icon('copy', 20))
  let reset = 0
  b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text) } catch { return }
    b.replaceChildren(icon('checks', 20))
    b.setAttribute('aria-label', 'Nusxalandi')
    b.dataset.done = '1'
    clearTimeout(reset)
    reset = setTimeout(() => { b.replaceChildren(icon('copy', 20)); b.setAttribute('aria-label', label); delete b.dataset.done }, 5000)
  })
  return b
}

/** a button that runs one request, shows what is happening and what came of it in the line under it (the person never presses twice) */
export function Action({ label, busy, run, variant = 'primary' }) {
  const note = h('p', { class: 'muted small hint', role: 'status', 'aria-live': 'polite' })
  const btn = Button({ label, block: true, variant, onClick: async () => {
    if (btn.disabled) return
    btn.disabled = true
    note.textContent = busy
    try {
      const done = await run()
      if (done.keep) return // the control was replaced by what `run` drew
      note.textContent = done.message
      if (done.again) btn.disabled = false
    } catch (e) {
      note.textContent = e.message || 'Bajarilmadi'
      btn.disabled = false
    }
  } })
  return h('div', { class: 'stack' }, btn, note)
}

