// The admin's panel: the figures, who asked for access (answer with one tap), everyone who is in (open a person to choose what they may do), and a way to add someone by ID.
import { h } from '../ui/h.js'
import { Button, Card, Empty, Field, Select, Stats, Status } from '../ui/components.js'
import { icon } from '../ui/icons.js'
import { api } from '../core/api.js'
import { go } from '../core/router.js'
import { toast } from '../ui/toast.js'
import { initials, personName, stateOf } from './people.js'

function requestCard(r, redraw) {
  const act = (action, said) => async () => {
    try { await api.adminRequest({ id: r.id, action }); toast(said); redraw() } catch (e) { toast(e.message) }
  }
  return h('div', { class: 'reqcard' },
    h('div', { class: 'reqcard__head' },
      h('span', { class: 'avatar' }, initials(r.name, r.id)),
      h('div', { class: 'reqcard__who' }, h('b', {}, r.name || 'Nomaʼlum'), h('span', { class: 'mono small muted' }, `${r.username ? `@${r.username} · ` : ''}${r.id}`))),
    h('div', { class: 'reqcard__acts' },
      Button({ label: 'Koʻrish', size: 'small', variant: 'primary', onClick: act('grant_view', 'Koʻrish ruxsati berildi') }),
      Button({ label: 'Toʻliq', size: 'small', variant: 'tonal', onClick: act('grant_full', 'Toʻliq ruxsat berildi') })),
    h('div', { class: 'reqcard__acts' },
      Button({ label: 'Rad etish', size: 'small', onClick: act('reject', 'Rad etildi') }),
      Button({ label: 'Bloklash', size: 'small', variant: 'danger', onClick: act('block', 'Bloklandi') })))
}

function userRow(u, features) {
  const st = stateOf(u, features)
  return h('button', { type: 'button', class: `urow${u.role === 'blocked' ? ' urow--blocked' : ''}`, on: { click: () => go({ name: 'adminUser', key: u.id }) } },
    h('span', { class: `avatar${u.role === 'blocked' ? ' avatar--off' : ''}` }, initials(u.name, u.id)),
    // the name has the whole width; the state and the ID sit on the line under it (a wide state pill beside the name cut it to «Nurmamatov …»)
    h('span', { class: 'urow__main' }, h('span', { class: 'urow__name' }, personName(u)), h('span', { class: 'urow__meta' }, Status(st.kind, st.label), h('span', { class: 'urow__sub mono' }, `${u.id}${u.env ? ' · Render' : ''}`))),
    icon('chevron', 16))
}

export async function adminScreen(route, ctx) {
  const j = await api.adminUsers(ctx)
  const body = h('div', { class: 'stack' })
  let query = ''
  let adding = false
  const redraw = async () => draw(await api.adminUsers())
  const draw = (data) => {
    const users = data.users.filter((u) => !query || `${personName(u)} ${u.id}`.toLowerCase().includes(query))
    const blocked = data.users.filter((u) => u.role === 'blocked').length
    const idBox = h('input', { type: 'text', inputMode: 'numeric', placeholder: 'Telegram ID (raqam)', autocomplete: 'off', class: 'plain-input mono' })
    const preset = Select({ label: 'Ruxsat', value: 'v', options: [{ value: 'v', label: 'Faqat koʻrish' }, { value: 'f', label: 'Hammasi' }, { value: 'n', label: 'Hech narsa' }], onPick: () => {} })
    const add = Button({ label: 'Qoʻshish', variant: 'primary', block: true, onClick: async () => {
      const id = idBox.value.trim()
      if (!/^\d{5,15}$/.test(id)) return toast('ID faqat raqamlardan iborat boʻlishi kerak')
      try { await api.adminUser({ id, action: 'add', arg: preset.select.value }); adding = false; toast('Qoʻshildi'); redraw() } catch (e) { toast(e.message) }
    } })
    body.replaceChildren(...[
      h('div', { class: 'pagehead' }, h('div', {}, h('h2', { class: 'pagehead__title' }, 'Foydalanuvchilar'), h('p', { class: 'pagehead__line' }, 'Kim nimani koʻra olishini shu yerda belgilaysiz.'))),
      Stats([data.users.length - blocked, 'ruxsatli'], [data.requests.length, 'soʻrov'], [blocked, 'bloklangan']),
      !data.loaded && h('div', { class: 'empty empty--error' }, `Ruxsat roʻyxati Telegramdan oʻqilmadi${data.error ? ` (${data.error})` : ''}: oʻzgartirib boʻlmaydi. Birozdan soʻng qayta oching.`),
      data.requests.length > 0 && h('section', { class: 'stack' }, h('div', { class: 'sechead' }, h('h3', { class: 'sechead__title' }, `Yangi soʻrovlar · ${data.requests.length}`)), ...data.requests.map((r) => requestCard(r, redraw))),
      h('div', { class: 'sechead' }, h('h3', { class: 'sechead__title' }, `Hammasi · ${data.users.length}`), h('button', { type: 'button', class: 'sechead__act', on: { click: () => { adding = !adding; draw(data) } } }, adding ? 'Yopish' : '+ Qoʻshish')),
      adding && Card({}, h('div', { class: 'stack' }, idBox, preset, add, h('p', { class: 'muted small' }, 'Odam oʻz ID sini botdan (/start) koʻradi. Qoʻshilgach, unga xabar boradi.'))),
      data.users.length > 6 && Field({ placeholder: 'Ism yoki ID', compact: true, value: query, onInput: (v) => { query = v.trim().toLowerCase(); draw(data) } }).el,
      users.length ? h('div', { class: 'ulist' }, ...users.map((u) => userRow(u, data.features))) : Empty(data.users.length ? 'Hech kim topilmadi.' : 'Hozircha hech kim yoʻq. Odamlar botga yozib ruxsat soʻraydi yoki ID bilan qoʻshing.'),
    ].filter(Boolean))
  }
  draw(j)
  return h('div', { class: 'screen' }, body)
}
