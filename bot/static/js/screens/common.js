// Pieces several screens share.
import { h } from '../ui/h.js'
import { d } from '../core/text.js'
import { can } from '../core/me.js'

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
