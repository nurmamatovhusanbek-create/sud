// Bootstrap: theme, shell, routes, first route. Nothing else lives here.
import { launched, launchRoute } from './core/auth.js'
import { theme } from './core/theme.js'
import { waitForBackup } from './core/api.js'
import { telegram } from './core/telegram.js'
import { splashDone, splashFail, splashText } from './core/boot.js'
import { mountDebug } from './core/debug.js'
import { watchForUpdate } from './ui/update.js'
import { register, start } from './core/router.js'
import { mountShell } from './shell.js'
import { h } from './ui/h.js'
import { Empty } from './ui/components.js'
import { home } from './screens/home.js'
import { search } from './screens/search.js'
import { caseScreen } from './screens/case.js'
import { bill } from './screens/bill.js'
import { company } from './screens/company.js'
import { orderScreen } from './screens/order.js'
import { profileScreen } from './screens/profile.js'
import { adminScreen } from './screens/admin.js'
import { adminUserScreen } from './screens/admin-user.js'
import { remoteScreen } from './screens/remote.js'
import { lockedScreen } from './screens/locked.js'
import { loadMe } from './core/me.js'
import { watchNotices } from './core/notices.js'

theme.apply()
// the client's own theme changing while the page is open, and the person's switch: the page and Telegram's header follow
telegram.subscribe('theme_changed', (d) => theme.setTelegramParams(d.theme_params))
theme.onChange(() => telegram.refreshColours())
const head = document.getElementById('head')
const main = document.getElementById('main')

async function boot() {
  if (!launched) {
    main.replaceChildren(h('div', { class: 'screen' }, Empty('Bu sahifa Telegram ichida, botning «Qidiruv» tugmasi orqali ochilishi kerak.')))
    splashDone()
    return
  }
  // tell Telegram the page is up (its own placeholder goes), ask for fullscreen, follow the safe areas; our loading screen is what the person sees now
  telegram.start()
  mountDebug()
  // a bot that has just woken is still reading the backup: wait for it here, with a line that says so, instead of opening a screen that can only fail
  const backup = await waitForBackup({ onStatus: splashText })
  if (!backup.ready && backup.error) {
    splashFail(backup.error, () => location.reload())
    return
  }
  // who is this, and what is open to them: a person the bot does not know gets the «Bu bot yopiq» page (with a button that asks the admin) instead of screens that would all be refused
  let who
  try {
    who = await loadMe()
  } catch (e) {
    splashFail(e.message || 'Server javob bermadi', () => location.reload())
    return
  }
  if (!who.member) {
    main.replaceChildren(lockedScreen(who, { onAllowed: () => location.reload() }))
    splashDone()
    return
  }
  mountShell(head)
  watchForUpdate()
  watchNotices(who.unread)
  register('admin', adminScreen)
  register('adminUser', adminUserScreen)
  register('adminRemote', remoteScreen)
  register('home', home)
  register('search', search)
  register('case', caseScreen)
  register('bill', bill)
  register('company', company)
  register('order', orderScreen)
  register('profile', profileScreen)
  await start(main, launchRoute())
  splashDone()
}

boot()
