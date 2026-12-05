// «Qarshi tomonlar»: how a company fared in the published orders (as plaintiff and as defendant, from ITS side), whom it sued and who sued it. Read from the orders
// the backup holds; a company no order names shows nothing at all. The card is filled in after the screen is drawn (a slow answer never holds the page).
import { h } from '../ui/h.js'
import { Card, Kv, List, Row, SectionLabel } from '../ui/components.js'
import { api } from '../core/api.js'
import { can } from '../core/me.js'
import { go } from '../core/router.js'
import { num } from '../core/format.js'
import { d } from '../core/text.js'

const side = (title, s) => (s.cases > 0 ? Kv(title, `${num(s.cases)} ta ish · yutgan ${num(s.won)} · qisman ${num(s.partial)} · yutqazgan ${num(s.lost)}`, { raw: true }) : null)

const people = (title, list) => list.length > 0 && [
  SectionLabel(title),
  List(...list.map((x) => Row({
    icon: x.kind === 'person' ? 'user' : 'company',
    title: d(x.name),
    sub: [`${num(x.cases)} ta ish`, x.ours ? 'zaxiradagi kompaniya' : '', x.tin ? `STIR ${x.tin}` : ''].filter(Boolean).join(' · '),
    onOpen: x.tin ? () => go({ name: 'company', key: x.tin }) : undefined,
  }))),
]

/** the card for a company (STIR); an empty host until the answer comes, and nothing when there is none */
export function opponentCard(tin, signal) {
  const host = h('div', { class: 'stack' })
  if (!can('orders')) return host
  api.orderOpponent({ tin }, { signal }).then(({ opponent: o }) => {
    if (!o || o.asPlaintiff.cases + o.asDefendant.cases + o.sued.length + o.suedBy.length === 0) return
    host.replaceChildren(...[
      Card({ title: 'Qarorlardagi natijalari' },
        side('Daʼvogar sifatida', o.asPlaintiff), side('Javobgar sifatida', o.asDefendant),
        h('p', { class: 'muted small hint' }, 'Natija shu kompaniya tomonidan: yutgan = daʼvosi qanoatlantirilgan (daʼvogar) yoki rad etilgan (javobgar). Birinchi instansiya qarori boʻyicha.')),
      people('Kimga daʼvo qilgan', o.sued), people('Kim unga daʼvo qilgan', o.suedBy)].flat().filter(Boolean))
  }).catch(() => { /* the card is an extra: a failed call leaves the screen as it was */ })
  return host
}
