// What a person sees when the bot does not know them (or has turned them away): who they are, and a button that sends the admin a request.
import { h } from '../ui/h.js'
import { Button } from '../ui/components.js'
import { icon, logo } from '../ui/icons.js'
import { api } from '../core/api.js'

const SAID = {
  sent: 'Soʻrovingiz adminga yuborildi. Javob Telegramdagi chatga keladi.',
  waiting: 'Soʻrovingiz allaqachon yuborilgan: admin javobini kuting.',
  full: 'Hozir juda koʻp soʻrov bor. Keyinroq urinib koʻring.',
}

export function lockedScreen(me, { onAllowed } = {}) {
  const blocked = me.role === 'blocked'
  const note = h('p', { class: 'locked__note muted small' }, me.requested ? SAID.waiting : '')
  const ask = Button({ label: 'Ruxsat soʻrash', variant: 'primary', block: true, onClick: async () => {
    ask.disabled = true
    try {
      const j = await api.requestAccess()
      note.textContent = SAID[j.status] || SAID.sent
    } catch (e) {
      note.textContent = e.message
    } finally {
      ask.disabled = false
    }
  } })
  const again = Button({ label: 'Qayta tekshirish', block: true, onClick: () => onAllowed?.() })
  return h('div', { class: 'screen locked' },
    h('div', { class: 'locked__logo' }, logo(34)),
    h('h1', { class: 'locked__title' }, blocked ? 'Kirish yopilgan' : 'Bu bot yopiq'),
    h('p', { class: 'locked__lead' }, blocked ? 'Sizga bu botdan foydalanish ruxsat etilmagan.' : 'Foydalanish uchun admin ruxsat berishi kerak. Soʻrov yuboring: admin koʻrib chiqadi va javob chatga keladi.'),
    h('div', { class: 'locked__id' }, icon('user', 18), h('span', {}, 'Sizning ID'), h('b', { class: 'mono' }, me.id)),
    !blocked && h('div', { class: 'stack locked__actions' }, ask, again, note))
}
