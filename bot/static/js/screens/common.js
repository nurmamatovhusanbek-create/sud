// Pieces several screens share.
import { h } from '../ui/h.js'
import { Button } from '../ui/components.js'
import { back } from '../core/router.js'
import { d } from '../core/text.js'
import { can } from '../core/me.js'

export const COURT = { civil: 'Fuqarolik', economic: 'Iqtisodiy', administrative: 'Maʼmuriy', criminal: 'Jinoyat' }
export const courtName = (c) => COURT[c] || c || '—'

export function TopBar(...extra) {
  return h('div', { class: 'screen__top' }, Button({ label: '← Orqaga', onClick: back }), h('span', { class: 'grow' }), ...extra)
}

export const STAGE = { first: '1-instansiya', appeal: 'Apellyatsiya', cassation: 'Kassatsiya', inspection: 'Taftish' }

/** every tab of the home screen (the bottom bar) and the function that opens it; the last one («Boshqaruv») is for everybody */
export const ALL_TABS = [
  { value: 'hearings', label: 'Majlislar', icon: 'calendar', needs: 'hearings' },
  { value: 'bills', label: 'Toʻlovlar', icon: 'bill', needs: 'bills' },
  { value: 'orders', label: 'Qarorlar', icon: 'order', needs: 'orders' },
  { value: 'companies', label: 'Kompaniyalar', icon: 'company', needs: 'companies' },
  { value: 'account', label: 'Boshqaruv', icon: 'gear', needs: '' },
]
/** the tabs this person may open */
export const tabsFor = () => ALL_TABS.filter((t) => !t.needs || can(t.needs))

/** a company's name in Latin, or its STIR when the backup does not know the name */
export const companyTitle = (c) => d(c?.name) || c?.tin || ''

/** the company's side of a case */
export const ROLE = { plaintiff: 'Daʼvogar', defendant: 'Javobgar' }
