// The admin's panel: who asked for access (answer with one tap), everyone who is in (open a person to choose what they may do), and a way to add someone by ID.
import { h } from '../ui/h.js'
import { Button, Card, Empty, Field, Select } from '../ui/components.js'
import { icon } from '../ui/icons.js'
import { api } from '../core/api.js'
import { go } from '../core/router.js'
import { toast } from '../ui/toast.js'
import { TopBar } from './common.js'

const label = (u) => (u.name ? `${u.name.replace(/_/g, ' ')}` : `ID ${u.id}`)
const countOn = (u, features) => features.filter((f) => u.feats[f.key]).length

function requestCard(r, redraw) {
  const act = (action) => async () => {
    try { await api.adminRequest({ id: r.id, action }); toast(action.startsWith('grant') ? 'Ruxsat berildi' : action === 'block' ? 'Bloklandi' : 'Rad etildi'); redraw() } catch (e) { toast(e.message) }
  }
  return h('div', { class: 'reqcard' },
    h('div', { class: 'reqcard__who' }, h('b', {}, r.name || 'Nomaʼlum'), r.username && h('span', { class: 'muted' }, ` @${r.username}`), h('div', { class: 'mono small muted' }, `ID ${r.id}`)),
    h('div', { class: 'reqcard__acts' },
      Button({ label: 'Koʻrish', size: 'small', variant: 'primary', onClick: act('grant_view') }),
      Button({ label: 'Toʻliq', size: 'small', onClick: act('grant_full') }),
      Button({ label: 'Rad etish', size: 'small', onClick: act('reject') }),
      Button({ label: 'Bloklash', size: 'small', onClick: act('block') })))
}

function userRow(u, features) {
  const n = countOn(u, features)
  const state = u.role === 'blocked' ? 'Bloklangan' : u.mask === 255 ? 'Toʻliq' : n === 0 ? 'Hech narsa' : `${n}/${features.length} boʻlim`
  return h('button', { type: 'button', class: `urow${u.role === 'blocked' ? ' urow--blocked' : ''}`, on: { click: () => go({ name: 'adminUser', key: u.id }) } },
    h('span', { class: 'urow__ava' }, icon(u.role === 'blocked' ? 'lock' : 'user', 20)),
    h('span', { class: 'urow__main' }, h('span', { class: 'urow__name' }, label(u)), h('span', { class: 'urow__sub mono' }, `${u.id}${u.env ? ' · Render' : ''}`)),
    h('span', { class: `urow__state${u.role === 'blocked' ? ' urow__state--bad' : n === features.length ? ' urow__state--full' : ''}` }, state),
    icon('chevron', 16))
}

export async function adminScreen(route, ctx) {
  const j = await api.adminUsers(ctx)
  const body = h('div', { class: 'stack' })
  let query = ''
  const redraw = async () => { const k = await api.adminUsers(); draw(k) }
  const draw = (data) => {
    const users = data.users.filter((u) => !query || `${label(u)} ${u.id}`.toLowerCase().includes(query))
    const idBox = h('input', { type: 'text', inputMode: 'numeric', placeholder: 'Telegram ID (raqam)', autocomplete: 'off', class: 'plain-input mono' })
    const preset = Select({ label: 'Ruxsat', value: 'v', options: [{ value: 'v', label: 'Faqat koʻrish' }, { value: 'f', label: 'Hammasi' }, { value: 'n', label: 'Hech narsa' }], onPick: () => {} })
    const add = Button({ label: 'Qoʻshish', variant: 'primary', onClick: async () => {
      const id = idBox.value.trim()
      if (!/^\d{5,15}$/.test(id)) return toast('ID faqat raqamlardan iborat boʻlishi kerak')
      try { await api.adminUser({ id, action: 'add', arg: preset.select.value }); idBox.value = ''; toast('Qoʻshildi'); redraw() } catch (e) { toast(e.message) }
    } })
    body.replaceChildren(...[
      !data.loaded && h('div', { class: 'empty empty--error' }, 'Ruxsat roʻyxati Telegramdan oʻqilmadi: oʻzgartirib boʻlmaydi. Birozdan soʻng qayta oching.'),
      data.requests.length > 0 && Card({ title: `Yangi soʻrovlar · ${data.requests.length}` }, h('div', { class: 'stack' }, ...data.requests.map((r) => requestCard(r, redraw)))),
      Card({ title: `Foydalanuvchilar · ${data.users.length}` },
        data.users.length > 6 && h('div', { class: 'usearch' }, Field({ placeholder: 'Ism yoki ID', compact: true, value: query, onInput: (v) => { query = v.trim().toLowerCase(); draw(data) } }).el),
        users.length ? h('div', { class: 'ulist' }, ...users.map((u) => userRow(u, data.features))) : Empty(data.users.length ? 'Hech kim topilmadi.' : 'Hozircha hech kim yoʻq. Odamlar botga yozib ruxsat soʻraydi yoki ID bilan qoʻshing.')),
      Card({ title: 'ID bilan qoʻshish' }, h('div', { class: 'stack' }, idBox, preset, add, h('p', { class: 'muted small' }, 'Odam oʻz ID sini botdan (/start) koʻradi. Qoʻshilgach, unga xabar boradi.')))].filter(Boolean))
  }
  draw(j)
  return h('div', { class: 'screen' }, TopBar(), h('section', { class: 'hero' }, h('span', { class: 'hero__caption' }, 'Admin'), h('p', { class: 'hero__id hero__id--name' }, 'Foydalanuvchilar va ruxsatlar')), body)
}
