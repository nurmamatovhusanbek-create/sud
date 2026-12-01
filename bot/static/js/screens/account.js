// «Boshqaruv»: the person's own panel. Who they are and what is open to them, their reminders (the same settings /settings has), a way to ask for more,
// and, for the admin, the way into the admin panel.
import { h } from '../ui/h.js'
import { Button, Card, Segmented, Select } from '../ui/components.js'
import { theme } from '../core/theme.js'
import { icon } from '../ui/icons.js'
import { api } from '../core/api.js'
import { can, isAdmin, me } from '../core/me.js'
import { go } from '../core/router.js'
import { toast } from '../ui/toast.js'
import { initials } from './people.js'

const hhmm = (c) => (c === 'off' ? 'Oʻchiq' : `${c.slice(0, 2)}:${c.slice(2)}`)

/** the reminder card: three drop-downs and the company scope; every change is one call and the card shows what the server kept */
function reminders() {
  const box = h('div', { class: 'stack' })
  const draw = (p) => {
    const pick = (code) => async (v) => {
      try { draw((await api.prefsPress(`${code}:${v}`)).prefs) } catch (e) { toast(e.message); draw(p) }
    }
    const sel = (label, code, options, value, fmt) => Select({ label, value, options: options.map((o) => ({ value: String(o), label: fmt(o) })), onPick: pick(code) })
    const all = p.tins.length === 0
    box.replaceChildren(
      h('div', { class: 'filters-grid' },
        sel('Ertalab', 'm', [...p.options.morning, 'off'], p.morning, hhmm),
        sel('Kechqurun', 'e', [...p.options.evening, 'off'], p.evening, hhmm),
        sel('Necha kun', 'd', p.options.days, String(p.days), (d) => `${d} kun`)),
      h('div', { class: 'split' }, h('span', { class: 'muted small' }, all ? 'Hamma kompaniyalar' : `${p.tins.length} ta kompaniya tanlangan`),
        all ? null : Button({ label: 'Hammasi', size: 'small', onClick: async () => { try { draw((await api.prefsPress('c:all')).prefs) } catch (e) { toast(e.message) } } })),
      h('div', { class: 'chips' }, ...p.companies.slice(0, 40).map((c) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(p.tins.includes(c.tin)), on: { click: async () => { try { draw((await api.prefsPress(`c:${c.tin}`)).prefs) } catch (e) { toast(e.message) } } } }, c.name ? c.name.slice(0, 22) : c.tin))),
      h('p', { class: 'muted small' }, 'Vaqt Oʻzbekiston vaqti bilan. Majlis boʻlmasa, xabar kelmaydi.'))
  }
  api.prefs().then((j) => draw(j.prefs)).catch((e) => box.replaceChildren(h('p', { class: 'muted small' }, e.message)))
  return box
}

const LOOKS = [{ value: 'auto', label: 'Avto' }, { value: 'light', label: 'Yorugʻ' }, { value: 'dark', label: 'Qorongʻi' }]
const LOOK_HINT = { auto: 'Telegram mavzusiga ergashadi', light: 'Doim yorugʻ', dark: 'Doim qorongʻi' }

/** «Koʻrinish»: Avto (Telegram's own theme, live), Yorugʻ, Qorongʻi; remembered on this device */
function appearance() {
  const box = h('div', { class: 'stack' })
  const draw = () => box.replaceChildren(
    Segmented(LOOKS, theme.mode, (v) => { theme.setMode(v); draw() }),
    h('p', { class: 'muted small' }, LOOK_HINT[theme.mode] + (theme.mode === 'auto' ? ` (hozir ${theme.resolved() === 'dark' ? 'qorongʻi' : 'yorugʻ'})` : '') + '. Tanlov shu qurilmada saqlanadi.'))
  draw()
  theme.onChange(() => { if (box.isConnected) draw() })
  return box
}

export function accountTab() {
  const m = me()
  const kids = []
  kids.push(h('section', { class: 'profile' },
    h('span', { class: `avatar avatar--lg${isAdmin() ? ' avatar--admin' : ''}` }, initials(m.name, m.id)),
    h('div', { class: 'profile__main' },
      h('div', { class: 'profile__name' }, m.name || 'Foydalanuvchi'),
      h('div', { class: 'profile__id mono' }, `ID ${m.id}`)),
    h('span', { class: `rolebadge${isAdmin() ? ' rolebadge--admin' : ''}` }, isAdmin() ? 'Admin' : 'Foydalanuvchi')))
  if (isAdmin()) {
    kids.push(h('button', { type: 'button', class: 'admincta', on: { click: () => go({ name: 'admin' }) } },
      h('span', { class: 'admincta__ico' }, icon('shield', 22)),
      h('span', { class: 'admincta__text' }, h('b', {}, 'Admin panel'), h('span', {}, 'Foydalanuvchilar, ruxsatlar va soʻrovlar')),
      icon('chevron', 18)))
  }
  kids.push(Card({ title: 'Sizga ochiq boʻlimlar' }, h('div', { class: 'perms' }, ...m.features.map((f) =>
    h('div', { class: `perm${m.feats[f.key] ? ' perm--on' : ''}` }, h('span', { class: 'perm__mark' }, m.feats[f.key] ? icon('check', 16) : icon('lock', 14)), h('span', { class: 'perm__label' }, f.label))))))
  kids.push(Card({ title: 'Koʻrinish' }, appearance()))
  if (can('remind')) kids.push(Card({ title: 'Eslatmalar' }, reminders()))
  if (!isAdmin()) {
    const note = h('p', { class: 'muted small' }, 'Kerakli boʻlim yopiq boʻlsa, adminga soʻrov yuboring.')
    const ask = Button({ label: 'Qoʻshimcha ruxsat soʻrash', block: true, onClick: async () => {
      ask.disabled = true
      try { const j = await api.requestAccess(); note.textContent = j.status === 'waiting' ? 'Soʻrovingiz allaqachon yuborilgan.' : 'Soʻrov adminga yuborildi.' } catch (e) { note.textContent = e.message } finally { ask.disabled = false }
    } })
    kids.push(Card({}, h('div', { class: 'stack' }, ask, note)))
  }
  return h('div', { class: 'stack' }, ...kids)
}
