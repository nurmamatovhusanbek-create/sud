// One person: who they are, a quick choice (view only / everything / nothing), a switch for every function in two groups, block and remove.
import { h } from '../ui/h.js'
import { Button, Card, Segmented, Status, Switch } from '../ui/components.js'
import { api } from '../core/api.js'
import { back } from '../core/router.js'
import { toast } from '../ui/toast.js'
import { initials, personName, stateOf } from './people.js'

const VIEW = 27
const GROUPS = [['Maʼlumotni koʻrish', ['companies', 'cases', 'bills', 'hearings', 'orders']], ['Amallar', ['files', 'ask', 'remind']]]

export async function adminUserScreen(route, ctx) {
  const all = await api.adminUsers(ctx)
  const features = all.features
  const found = all.users.find((u) => u.id === route.key)
  if (!found) return h('div', { class: 'screen' }, h('div', { class: 'empty' }, 'Bu foydalanuvchi roʻyxatda yoʻq.'))
  const root = h('div', { class: 'stack' })
  const act = async (body, said) => {
    const j = await api.adminUser({ id: route.key, ...body })
    if (said) toast(said)
    return j.user
  }
  const draw = (u) => {
    const blocked = u.role === 'blocked'
    const st = stateOf(u, features)
    let removing = false
    const remove = Button({ label: 'Roʻyxatdan oʻchirish', variant: 'danger', block: true, onClick: async () => {
      if (!removing) { removing = true; remove.textContent = 'Ha, oʻchirilsin'; setTimeout(() => { removing = false; remove.textContent = 'Roʻyxatdan oʻchirish' }, 4000); return }
      try { await act({ action: 'remove' }, 'Oʻchirildi'); back() } catch (e) { toast(e.message) }
    } })
    const quick = u.mask === 255 ? 'f' : u.mask === VIEW ? 'v' : u.mask === 0 ? 'n' : ''
    root.replaceChildren(...[
      h('section', { class: 'person' },
        h('span', { class: `avatar avatar--lg${blocked ? ' avatar--off' : ''}` }, initials(u.name, u.id)),
        h('div', { class: 'person__main' }, h('h2', { class: 'person__name' }, personName(u)), h('div', { class: 'person__id mono' }, `ID ${u.id}${u.env ? ' · Render roʻyxati' : ''}`)),
        Status(st.kind, st.label)),
      u.env && h('p', { class: 'muted small note' }, 'Bu odam Render sozlamasidagi roʻyxatda: toʻliq ruxsati bor. Biror boʻlimni oʻzgartirsangiz, uning oʻz yozuvi yaratiladi.'),
      blocked
        ? Card({}, h('p', { class: 'muted' }, 'Bu odam bloklangan: bot unga javob bermaydi.'), Button({ label: 'Blokdan chiqarish', variant: 'primary', block: true, onClick: async () => { try { draw(await act({ action: 'unblock' }, 'Blokdan chiqarildi')) } catch (e) { toast(e.message) } } }))
        : [
          Segmented([{ value: 'v', label: 'Faqat koʻrish' }, { value: 'f', label: 'Hammasi' }, { value: 'n', label: 'Hech narsa' }], quick, async (arg) => { try { draw(await act({ action: 'preset', arg }, 'Saqlandi')) } catch (e) { toast(e.message) } }),
          ...GROUPS.map(([title, keys]) => Card({ title }, h('div', { class: 'switches' }, ...features.filter((f) => keys.includes(f.key)).map((f) => Switch({ label: f.label, hint: f.hint, checked: u.feats[f.key], onChange: async () => { const next = await act({ action: 'toggle', arg: f.key }); u.feats = next.feats; u.mask = next.mask } }))))),
        ],
      Card({ title: 'Xavfli amallar' }, h('div', { class: 'stack' }, !blocked && Button({ label: 'Bloklash', variant: 'danger', block: true, onClick: async () => { try { draw(await act({ action: 'block' }, 'Bloklandi')) } catch (e) { toast(e.message) } } }), remove))
    ].flat().filter(Boolean))
  }
  draw(found)
  return h('div', { class: 'screen' }, root)
}
