// One person: who they are, a switch for every function, quick sets (view only / everything / nothing), block and remove.
import { h } from '../ui/h.js'
import { Button, Card, Switch } from '../ui/components.js'
import { api } from '../core/api.js'
import { back } from '../core/router.js'
import { toast } from '../ui/toast.js'
import { TopBar } from './common.js'

export async function adminUserScreen(route, ctx) {
  const all = await api.adminUsers(ctx)
  const features = all.features
  const found = all.users.find((u) => u.id === route.key)
  if (!found) return h('div', { class: 'screen' }, TopBar(), h('div', { class: 'empty' }, 'Bu foydalanuvchi roʻyxatda yoʻq.'))
  const root = h('div', { class: 'stack' })
  const act = async (body, said) => {
    const j = await api.adminUser({ id: route.key, ...body })
    if (said) toast(said)
    return j.user
  }
  const draw = (u) => {
    const blocked = u.role === 'blocked'
    let removing = false
    const remove = Button({ label: 'Oʻchirish', onClick: async () => {
      if (!removing) { removing = true; remove.textContent = 'Ha, oʻchirilsin'; setTimeout(() => { removing = false; remove.textContent = 'Oʻchirish' }, 4000); return }
      try { await act({ action: 'remove' }, 'Oʻchirildi'); back() } catch (e) { toast(e.message) }
    } })
    root.replaceChildren(...[
      h('section', { class: 'hero' },
        h('span', { class: 'hero__caption' }, u.word),
        h('p', { class: 'hero__id hero__id--name' }, u.name ? u.name.replace(/_/g, ' ') : `ID ${u.id}`),
        h('p', { class: 'hero__line mono' }, `ID ${u.id}`)),
      u.env && h('p', { class: 'muted small note' }, 'Bu odam Render sozlamasidagi roʻyxatda: toʻliq ruxsati bor. Biror boʻlimni oʻzgartirsangiz, uning oʻz yozuvi yaratiladi.'),
      blocked ? Card({}, h('p', { class: 'muted' }, 'Bu odam bloklangan: bot unga javob bermaydi.'), Button({ label: 'Blokdan chiqarish', variant: 'primary', block: true, onClick: async () => { try { draw(await act({ action: 'unblock' }, 'Blokdan chiqarildi')) } catch (e) { toast(e.message) } } })) :
        Card({ title: 'Nimalar ochiq' },
          h('div', { class: 'quicksets' },
            ...[['v', 'Faqat koʻrish'], ['f', 'Hammasi'], ['n', 'Hech narsa']].map(([arg, text]) => Button({ label: text, size: 'small', onClick: async () => { try { draw(await act({ action: 'preset', arg }, text)) } catch (e) { toast(e.message) } } }))),
          h('div', { class: 'switches' }, ...features.map((f) => Switch({ label: f.label, hint: f.hint, checked: u.feats[f.key], onChange: async () => { const next = await act({ action: 'toggle', arg: f.key }); u.feats = next.feats } })))),
      Card({}, h('div', { class: 'cluster' }, !blocked && Button({ label: 'Bloklash', onClick: async () => { try { draw(await act({ action: 'block' }, 'Bloklandi')) } catch (e) { toast(e.message) } } }), remove))].filter(Boolean))
  }
  draw(found)
  return h('div', { class: 'screen' }, TopBar(), root)
}
