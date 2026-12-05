// «Masofaviy boshqaruv» (admin only): start or stop the download of orders and the parties job on the operator's computer, and recheck the companies with no STIR, when the app
// has stopped. Every command needs a proof: the phone's own fingerprint / face (Telegram keeps a secret behind it) or the admin's password. One good proof is a grant for ten
// minutes (kept in memory only, never written anywhere). The bot checks everything again (admin id, fresh launch data, proof, lock); this page only asks.
import { h } from '../ui/h.js'
import { Button, Card, Empty, Segmented, Select, Status } from '../ui/components.js'
import { api } from '../core/api.js'
import { telegram } from '../core/telegram.js'
import { toast } from '../ui/toast.js'
import { dmyTime } from '../core/format.js'

const PHASES = { running: 'ishlayapti', idle: 'toʻxtagan', paused: 'pauza', stopping: 'toʻxtayapti', done: 'tugadi', error: 'xato', waiting: 'kutmoqda', starting: 'boshlanmoqda' }
const phase = (p) => PHASES[p] || p || 'maʼlum emas'
const tone = (p) => (p === 'running' || p === 'starting' ? 'ok' : p === 'error' ? 'bad' : 'info')
const SCOPES = [{ value: 'downloaded', label: 'Yuklangan qarorlar' }, { value: 'all', label: 'Hamma qarorlar' }, { value: 'recheck', label: 'Aniqlanmaganlarni qayta tekshirish' }]
const BIO_WHY = {
  unsupported: 'Bu Telegram versiyasi barmoq izini qoʻllamaydi (7.2 dan yuqori kerak). Telegramni yangilang yoki parol bilan ishlating.',
  silent: 'Telegram javob bermadi: Telegram Desktop va Web barmoq izini qoʻllamaydi. Telefondagi Telegramdan oching yoki parol bilan ishlating.',
  unavailable: 'Telefoningizda barmoq izi / yuz ochilishi sozlanmagan (yoki qurilma qoʻllamaydi). Telefon sozlamalarida yoqing, keyin «Telefonni ulash» ni qayta bosing. Hozircha parol ishlaydi.',
  denied: 'Telegram bu bot uchun biometriyaga ruxsat bermagan. «Telegram biometriya sozlamasini ochish» ni bosing va botga ruxsat bering (yoqing), keyin «Telefonni ulash» ni qayta bosing. Hozircha parol ishlaydi.',
}
const eta = (s) => (s > 0 ? `${s >= 3600 ? `${Math.floor(s / 3600)} soat ` : ''}${Math.round((s % 3600) / 60)} daqiqa` : '')

export async function remoteScreen(route, ctx) {
  let state = await api.adminRemote(ctx)
  let grant = null // { value, exp }: after one good proof, ten minutes without asking again (memory only)
  let busy = false
  let mode = 'pw'
  let savedOnPhone = false
  let bioProblem = '' // why the fingerprint could not be used: shown with the way to fix it
  const pass = h('input', { type: 'password', class: 'plain-input', placeholder: 'Admin paroli', autocomplete: 'off', autocapitalize: 'off', spellcheck: false })
  let scope = 'downloaded'
  const root = h('div', { class: 'stack' })

  const grantLive = () => !!grant && grant.exp > Math.floor(Date.now() / 1000) + 5

  /** the proof for one command: a live grant, else the fingerprint, else the password; null when the person did not give one */
  async function proof(reason) {
    if (grantLive()) return { kind: 'grant', value: grant.value }
    if (mode === 'bio') {
      const secret = await telegram.biometry.secret(reason)
      if (!secret) { toast('Barmoq izi / yuz tasdiqlanmadi. Parol bilan urining yoki telefonni qayta ulang'); return null }
      return { kind: 'biometric', value: secret }
    }
    const v = pass.value
    if (!v) { toast('Admin parolini kiriting'); pass.focus(); return null }
    return { kind: 'password', value: v }
  }

  async function send(command, label, extra = {}) {
    if (busy) return
    if (!window.confirm(`${label}?`)) return
    busy = true
    try {
      const p = await proof(label)
      if (!p) return
      const r = await api.adminRemoteCommand({ command, ...extra, proof: p })
      grant = r.grant ? { value: r.grant, exp: r.grantExp } : grant
      pass.value = ''
      toast(r.queued === 'waiting' ? 'Buyruq allaqachon navbatda' : 'Buyruq ilovaga yuborildi: natija botda xabar boʻlib keladi')
    } catch (e) { toast(e.message) } finally { busy = false; await refresh() }
  }

  async function enroll() {
    if (!pass.value) { toast('Avval admin parolini kiriting: telefon shu bilan ulanadi'); pass.focus(); return }
    try {
      // the password is checked by the bot first (it is right or the bot says so); only then is the phone asked
      const r = await api.adminRemoteEnroll({ kind: 'password', value: pass.value })
      const why = await telegram.biometry.status()
      const ok = why === 'ready' && (await telegram.biometry.save(r.token, 'Masofaviy boshqaruvni barmoq izi bilan tasdiqlash'))
      pass.value = ''
      if (ok) { savedOnPhone = true; bioProblem = ''; mode = 'bio'; toast('Telefon ulandi: endi barmoq izi / yuz bilan tasdiqlaysiz') } else {
        bioProblem = why === 'ready' ? 'denied' : why
        mode = 'pw'
        toast('Parol toʻgʻri. Barmoq izi ulanmadi: sababi pastda yozilgan; parol bilan ishlayverasiz')
      }
    } catch (e) { toast(e.message) }
    draw()
  }

  async function refresh() {
    try { state = await api.adminRemote() } catch { /* the old state stays; the next look tries again */ }
    if (root.isConnected) draw()
  }

  /** one line of the status card: its name at the left, its pill (and a figure) at the right; a longer note goes under it, never beside it */
  const rrow = (name, pill, figure, note) => h('div', { class: 'rrow' },
    h('div', { class: 'rrow__top' }, h('span', { class: 'rrow__k' }, name), h('span', { class: 'rrow__v' }, pill, figure && h('span', { class: 'mono small' }, figure))),
    note && h('div', { class: 'rrow__note muted small' }, note))
  const jobLine = (title, j, note = '') => (j ? rrow(title, Status(tone(j.phase), phase(j.phase)), j.total ? `${j.done}/${j.total}` : '', [note, j.note].filter(Boolean).join(' · ')) : null)

  function draw() {
    const app = state.app
    const heard = state.appAgo >= 0 ? (state.appAgo < 90 ? 'hozir' : `${Math.round(state.appAgo / 60)} daqiqa oldin`) : 'hali eshitilmadi'
    const locked = state.lockedFor > 0
    root.replaceChildren(...[
      h('div', { class: 'pagehead' }, h('div', {}, h('h2', { class: 'pagehead__title' }, 'Masofaviy boshqaruv'), h('p', { class: 'pagehead__line' }, 'Kompyuterdagi ilova toʻxtab qolsa, yuklash va aniqlashni shu yerdan yurgizing.'))),
      Card({ title: 'Ilova holati' },
        h('div', { class: 'rlist' },
          rrow('Aloqa', state.linked ? Status('ok', 'ulangan') : Status('bad', 'yoʻq'), '', state.linked ? `ilova ${heard} xabar berdi` : ''),
          app && rrow('Boshqaruv', app.remote ? Status('ok', 'yoqilgan') : Status('bad', 'oʻchiq'), '', app.remote ? '' : 'Kompyuterdagi Sozlamalar › Telegram da yoqing'),
          app && jobLine('Yuklash', app.download),
          app && jobLine('Tomonlar', app.parties, [(SCOPES.find((s) => s.value === app.parties.scope) || {}).label, app.parties.unconfirmed ? `${app.parties.unconfirmed} ta aniqlanmagan` : '', eta(app.parties.etaSec) && `~${eta(app.parties.etaSec)}`].filter(Boolean).join(' · ')),
          !app && h('p', { class: 'muted small' }, 'Ilova hali holatini yuborgani yoʻq (u bot bilan ulangach koʻrinadi).'),
          state.waiting > 0 && h('p', { class: 'muted small' }, `${state.waiting} ta buyruq ilovani kutmoqda`),
          !state.password && h('p', { class: 'muted small' }, 'Parol oʻrnatilmagan: Render › Environment › ADMIN_PASSWORD (kamida 8 belgi). Busiz telefonni ulab boʻlmaydi.'))),
      locked && h('div', { class: 'empty empty--error' }, `Juda koʻp xato urinish: eshik ${Math.ceil(state.lockedFor / 60)} daqiqaga yopiq.`),
      Card({ title: 'Tasdiqlash' },
        h('div', { class: 'stack' },
          telegram.biometry.supported && Segmented([{ value: 'bio', label: 'Barmoq izi / yuz' }, { value: 'pw', label: 'Parol' }], mode, (v) => { mode = v; draw() }),
          mode === 'bio' && !savedOnPhone && h('p', { class: 'muted small' }, 'Bu telefon hali ulanmagan: parolni yozib, «Telefonni ulash» ni bosing. Keyin parol kerak boʻlmaydi.'),
          mode === 'pw' || !savedOnPhone ? pass : null,
          bioProblem && h('div', { class: 'stack' },
            h('p', { class: 'muted small' }, BIO_WHY[bioProblem] || BIO_WHY.denied),
            bioProblem === 'denied' && Button({ label: 'Telegram biometriya sozlamasini ochish', variant: 'tonal', block: true, onClick: () => telegram.biometry.openSettings() })),
          telegram.biometry.supported && !savedOnPhone && Button({ label: 'Telefonni ulash', variant: 'tonal', block: true, onClick: enroll }),
          grantLive() && h('p', { class: 'muted small' }, 'Tasdiqlandi: 10 daqiqa davomida qayta soʻralmaydi.'))),
      Card({ title: 'Yuklash' },
        h('div', { class: 'stack' },
          Button({ label: 'Yuklashni boshlash', variant: 'primary', block: true, disabled: locked, onClick: () => send('downloads_run', 'Yuklashni boshlash') }),
          Button({ label: 'Yuklashni toʻxtatish', block: true, disabled: locked, onClick: () => send('downloads_stop', 'Yuklashni toʻxtatish') }))),
      Card({ title: 'Tomonlarni aniqlash' },
        h('div', { class: 'stack' },
          Select({ label: 'Nimani', value: scope, options: SCOPES, onPick: (v) => { scope = v } }),
          Button({ label: 'Boshlash', variant: 'primary', block: true, disabled: locked, onClick: () => send('parties_start', `Tomonlarni aniqlash (${SCOPES.find((s) => s.value === scope).label})`, { scope }) }),
          Button({ label: 'Qayta tekshirish', variant: 'tonal', block: true, disabled: locked, onClick: () => send('parties_recheck', 'Aniqlanmaganlarni qayta tekshirish') }),
          Button({ label: 'Toʻxtatish', block: true, disabled: locked, onClick: () => send('parties_stop', 'Tomonlarni toʻxtatish') }))),
      Card({ title: 'Oxirgi urinishlar' },
        state.audit.length
          ? h('div', { class: 'rlist' }, ...state.audit.map((a) => rrow(dmyTime(a.at), Status(a.ok ? 'ok' : 'bad', a.ok ? 'bajarildi' : 'rad etildi'), '', `${a.what} · ${a.how}`)))
          : Empty('Hali urinish boʻlmagan.')),
    ].filter(Boolean))
  }

  draw()
  // what the phone has saved is asked AFTER the screen is up (a client that does not answer must not hold the page back)
  if (telegram.biometry.supported) {
    telegram.biometry.info().then((info) => {
      savedOnPhone = !!(info && info.available && info.token_saved)
      if (savedOnPhone) mode = 'bio'
      if (root.isConnected && document.activeElement !== pass) draw()
    })
  }
  // the state is looked at again every few seconds while the page is open (a job's progress, the lock); it stops when the page is left; not while the password is being typed
  const timer = setInterval(() => { if (!root.isConnected) clearInterval(timer); else if (document.activeElement !== pass) refresh() }, 8000)
  return h('div', { class: 'screen' }, root)
}
