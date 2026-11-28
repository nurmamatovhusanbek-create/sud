// The home screen is four tabs (the bottom bar): «Majlislar», «Toʻlovlar», «Qarorlar», «Kompaniyalar». Each is a screen of its own; this one only picks.
import { h } from '../ui/h.js'
import { api } from '../core/api.js'
import { setHint } from '../shell.js'
import { hearingsTab } from './hearings.js'
import { billsTab } from './bills-tab.js'
import { companiesTab } from './companies.js'
import { ordersTab } from './orders.js'
import { tabsFor } from './common.js'
import { accountTab } from './account.js'
import { can } from '../core/me.js'

export async function home(route, ctx) {
  // the header's one-line hint (how much the backup holds, as of when) comes from the cheap companies call
  if (can('companies') || can('hearings') || can('bills') || can('orders')) api.companies(ctx).then((j) => setHint(j.info)).catch(() => {})
  const tabs = tabsFor()
  const tab = tabs.some((t) => t.value === route.tab) ? route.tab : tabs[0].value
  const body = tab === 'hearings' ? hearingsTab(route, ctx) : tab === 'bills' ? await billsTab(route, ctx) : tab === 'orders' ? ordersTab(route, ctx) : tab === 'account' ? accountTab() : await companiesTab(route, ctx)
  return h('div', { class: 'screen' }, body)
}
