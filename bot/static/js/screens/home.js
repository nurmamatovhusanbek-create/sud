// The home screen is the bottom bar's tabs: «Bosh» (the dashboard), «Majlislar», «Qarorlar», «Kompaniyalar», «Boshqaruv»; «Toʻlovlar» is opened from the dashboard. Each is a screen of its own; this one only picks.
import { h } from '../ui/h.js'
import { api } from '../core/api.js'
import { setHint } from '../shell.js'
import { hearingsTab } from './hearings.js'
import { billsTab } from './bills-tab.js'
import { companiesTab } from './companies.js'
import { ordersTab } from './orders.js'
import { openableTab, tabsFor } from './common.js'
import { accountTab } from './account.js'
import { noticesTab } from './notices.js'
import { overviewTab } from './overview.js'
import { can } from '../core/me.js'

export async function home(route, ctx) {
  // the header's one-line hint (how much the backup holds, as of when) comes from the cheap companies call
  if (can('companies') || can('hearings') || can('bills') || can('orders')) api.companies(ctx).then((j) => setHint(j.info)).catch(() => {})
  const tabs = tabsFor()
  const tab = openableTab(route.tab) ? route.tab : tabs[0].value
  const body = tab === 'hearings' ? hearingsTab(route, ctx) : tab === 'bills' ? await billsTab(route, ctx) : tab === 'orders' ? ordersTab(route, ctx) : tab === 'account' ? accountTab() : tab === 'notices' ? await noticesTab(ctx) : tab === 'overview' ? await overviewTab(route, ctx) : await companiesTab(route, ctx)
  return h('div', { class: 'screen' }, body)
}
