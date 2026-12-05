// The frame around every screen: a slim top bar (the logo on the home tabs, a back arrow on every other screen; the page's title; a search button) and the bottom
// tab bar. The search itself is a screen of its own (screens/search.js), so the bar never carries a permanent field.
import { h } from './ui/h.js'
import { IconButton } from './ui/components.js'
import { telegram } from './core/telegram.js'
import { logo, icon } from './ui/icons.js'
import { dmyIso, num } from './core/format.js'
import { back, go, onRoute } from './core/router.js'
import { TabBar } from './ui/components.js'
import { openableTab, tabsFor } from './screens/common.js'
import { onUnread, unreadCount } from './core/notices.js'

/** what the bar says on a screen that is not a tab */
const TITLES = { search: 'Qidiruv', case: 'Ish', bill: 'Kvitansiya', company: 'Kompaniya', order: 'Qaror', admin: 'Admin panel', adminUser: 'Foydalanuvchi', adminRemote: 'Boshqaruv' }

let info = null
/** the backup's state line, kept for the home screen and «Boshqaruv» (the bar no longer shows it) */
export function setHint(next) { info = next || info }
export const backupLine = () => (info ? (info.ready ? `${num(info.indexed)} yozuv · ${info.companies} kompaniya · zaxira ${dmyIso(info.backupAt)}` : 'Zaxira yuklanmoqda…') : '')

/** the bottom bar follows the route: a tab is marked only on the home screen, a detail screen marks none */
function mountTabBar() {
  const bar = document.getElementById('tabbar')
  if (!bar) return
  onRoute((r) => {
    const tabs = tabsFor()
    bar.replaceChildren(...TabBar(tabs, r.name === 'home' ? (tabs.some((t) => t.value === r.tab) ? r.tab : tabs[0].value) : null, (tab) => go({ name: 'home', tab }), { icon: 'search', label: 'Qidirish', onClick: () => go({ name: 'search', q: '' }) }))
  })
}

/** the pinned title bar turns to glass once the page has scrolled (css/components/nav.css); one listener for the life of the page */
function watchScroll() {
  const mark = () => { const on = window.scrollY > 8; if (on !== (document.documentElement.dataset.scrolled === '1')) { if (on) document.documentElement.dataset.scrolled = '1'; else delete document.documentElement.dataset.scrolled } }
  window.addEventListener('scroll', mark, { passive: true })
  mark()
}

export function mountShell(headEl) {
  mountTabBar()
  watchScroll()
  const lead = h('span', { class: 'shell-lead' })
  const title = h('h1', { class: 'shell-title' }, '')
  // the search is the bottom bar's main action now; the bar's right side is the settings («Boshqaruv») door
  const acctBtn = h('button', { type: 'button', class: 'shell-search', 'aria-label': 'Boshqaruv', on: { click: () => go({ name: 'home', tab: 'account' }) } }, icon('gear', 20))
  // the bell: the notifications (the count is learned at start and looked at again once an hour: core/notices.js); it sits beside the settings gear
  const badge = h('span', { class: 'shell-bell__badge', 'aria-hidden': 'true' })
  const bell = h('button', { type: 'button', class: 'shell-search shell-bell', on: { click: () => go({ name: 'home', tab: 'notices' }) } }, icon('bell', 20), badge)
  const showCount = (n) => {
    badge.textContent = n > 9 ? '9+' : String(n)
    badge.classList.toggle('hidden', n < 1)
    bell.setAttribute('aria-label', n > 0 ? `Bildirishnomalar: ${n} ta yangi` : 'Bildirishnomalar')
  }
  onUnread(showCount)
  showCount(unreadCount())
  // the fullscreen switch: only where the Telegram client can do it (Bot API 8.0+, phones); the icon follows the state the client reports
  const fs = telegram.can.fullscreen ? IconButton({ name: 'expand', label: 'Toʻliq ekran', onClick: () => telegram.toggleFullscreen() }) : null
  if (fs) {
    const show = (on) => { fs.replaceChildren(icon(on ? 'shrink' : 'expand', 20)); fs.setAttribute('aria-label', on ? 'Toʻliq ekrandan chiqish' : 'Toʻliq ekran') }
    telegram.onFullscreen(show)
    show(telegram.isFullscreen()) // the client may have answered before the shell was drawn (the loading screen was up)
  }
  onRoute((r) => {
    const home = r.name === 'home'
    const tabs = tabsFor()
    const tab = openableTab(r.tab) || tabs[0]
    title.textContent = home ? (tab?.title || tab?.label || 'Sud tizimi') : (TITLES[r.name] || 'Sud tizimi')
    lead.replaceChildren(home
      ? h('button', { type: 'button', class: 'brand', 'aria-label': 'Bosh sahifa', on: { click: () => go({ name: 'home', tab: tabs[0].value }) } }, logo(26))
      : h('button', { type: 'button', class: 'shell-back', 'aria-label': 'Orqaga', on: { click: back } }, icon('back', 20)))
    acctBtn.classList.toggle('hidden', home && r.tab === 'account')
    bell.classList.toggle('hidden', home && r.tab === 'notices')
  })
  headEl.append(h('div', { class: 'shell-bar' }, lead, title, bell, acctBtn, fs))
  document.body.append(h('div', { class: 'loadbar', 'aria-hidden': 'true' }))
}

