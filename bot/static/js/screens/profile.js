// «Sudya» / «Sud»: how one judge or one court has decided the claims the backup holds (read from the published orders: nothing is asked from any site).
// Reached from an order's screen by tapping the judge or the court.
import { h } from '../ui/h.js'
import { Bars, Button, Card, Hero, Kv, SectionLabel } from '../ui/components.js'
import { Columns } from '../ui/kit/chart.js'
import { api } from '../core/api.js'
import { num } from '../core/format.js'
import { d } from '../core/text.js'
import { TopBar } from './common.js'
import { go } from '../core/router.js'

const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—')

/** «62% / 8% / 30%» (qanoatlantirildi / qisman / rad etildi) over the claims that WERE decided (the others are not a verdict on the claim) */
const verdict = (t) => {
  const decided = t.fulfilled + t.partial + t.rejected
  return decided ? `${pct(t.fulfilled, decided)} / ${pct(t.partial, decided)} / ${pct(t.rejected, decided)}` : '—'
}
const decidedOf = (t) => t.fulfilled + t.partial + t.rejected

const higher = (title, a) => {
  const n = a.upheld + a.reversed + a.other
  if (!n) return null
  return Card({ title },
    Kv('Oʻzgarishsiz qoldirilgan', `${num(a.upheld)} (${pct(a.upheld, n)})`, { raw: true }),
    Kv('Oʻzgartirilgan yoki bekor', `${num(a.reversed)} (${pct(a.reversed, n)})`, { raw: true }),
    a.other > 0 && Kv('Boshqa natija', num(a.other), { raw: true }))
}

export async function profileScreen(route, { signal }) {
  const judge = route.kind === 'judge'
  const { profile: p } = await api.orderProfile({ kind: route.kind, value: route.value }, { signal })
  const first = p.instances.find((i) => i.word === 'Birinchi instansiya')
  const asked = (o) => go({ name: 'home', tab: 'orders', ...o })
  return h('div', { class: 'screen stack' },
    TopBar(),
    Hero({ caption: judge ? 'Sudya' : 'Sud', id: d(p.value), name: true, line: `${num(p.total)} ta qaror` }),
    first && Card({ title: 'Daʼvolar (birinchi instansiya)' },
      Kv('Hal qilingan', num(decidedOf(first)), { raw: true }),
      Bars([
        { label: `Toʻliq ${pct(first.fulfilled, decidedOf(first))}`, value: first.fulfilled },
        { label: `Qisman ${pct(first.partial, decidedOf(first))}`, value: first.partial },
        { label: `Rad ${pct(first.rejected, decidedOf(first))}`, value: first.rejected },
      ])),
    higher('Apellyatsiya: bu qarorlar bilan nima boʻldi', p.appeal),
    higher('Kassatsiya: bu qarorlar bilan nima boʻldi', p.cassation),
    p.categories.length > 0 && [SectionLabel('Daʼvo turlari'), Card({},
      ...p.categories.map((c) => Kv(d(c.value), `${num(c.total)} ta · ${verdict(c)}`, { raw: true })))],
    p.years.length > 0 && [SectionLabel('Yillar'), Card({}, Columns(p.years.slice().reverse().map((y) => ({ label: y.year, a: y.total }))))],
    p.others.length > 0 && [SectionLabel(judge ? 'Sudlar' : 'Sudyalar'), Card({},
      ...p.others.map((o) => Kv(d(o.value), `${num(o.total)} ta · ${verdict(o)}`, { raw: true })))],
    p.outcomes.length > 0 && [SectionLabel('Natijalar'), Card({}, ...p.outcomes.map((o) => Kv(o.word, num(o.count), { raw: true })))],
    h('p', { class: 'muted small hint' }, 'Foizlar hal qilingan daʼvolardan: toʻliq qanoatlantirilgan / qisman / rad etilgan. Yuqori sud natijalari shu sudya / sud birinchi instansiyada chiqargan qarorlar boʻyicha. Qarorlar ilovada yuklangan va zaxiraga olingan boʻlsagina hisoblanadi.'),
    Button({ label: 'Qarorlarini koʻrish', onClick: () => asked(judge ? { judge: p.value } : { courtName: p.value }) }))
}
