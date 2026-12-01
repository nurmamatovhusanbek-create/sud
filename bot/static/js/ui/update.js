// «A new version is out»: Telegram keeps an open Mini App's page alive for a long time, so after the bot is updated the person would keep the OLD screens until they closed it by
// hand. `/health` carries an id of the files the bot serves (`build`); the page remembers the one it started with and, when it differs (checked when the page comes back to the
// front and every few minutes), shows a bar with «Yangilash». Never reloads by itself: the person may be in the middle of something.
import { h } from './h.js'

let started = ''
let bar = null

export function rememberBuild(id) {
  if (id && !started) started = String(id)
}

async function check() {
  if (bar) return
  try {
    const res = await fetch('/health', { cache: 'no-store' })
    const j = await res.json()
    rememberBuild(j.build)
    if (j.build && started && j.build !== started) {
      bar = h('div', { class: 'updatebar', role: 'status' },
        h('span', {}, 'Yangi versiya chiqdi'),
        h('button', { type: 'button', class: 'updatebar__btn', on: { click: () => location.reload() } }, 'Yangilash'))
      document.body.append(bar)
    }
  } catch { /* offline or asleep: asked again later */ }
}

export function watchForUpdate() {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check() })
  setInterval(check, 5 * 60_000)
}
