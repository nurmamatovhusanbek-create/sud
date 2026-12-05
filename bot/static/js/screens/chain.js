// «Ish yoʻli»: the instances of one case in order (first instance → appeal → cassation …) with what each decided, and in a line what the last one did to the one below.
// Drawn only when the case has more than one published order; every step opens its order.
import { h } from '../ui/h.js'
import { Card } from '../ui/components.js'
import { Timeline } from '../ui/kit/case.js'
import { OutcomePill } from '../ui/status.js'
import { go } from '../core/router.js'
import { d } from '../core/text.js'

/** what the last decision did to the earlier one, from its outcome (null when it says nothing about that) */
const LAST = {
  unchanged: 'Oxirgi instansiya quyi qarorni oʻzgarishsiz qoldirgan.',
  changed: 'Oxirgi instansiya quyi qarorni oʻzgartirgan.',
  cancelled: 'Oxirgi instansiya quyi qarorni bekor qilgan.',
}

export function chainCard(rows, currentPdfId = '') {
  if (!(rows?.length > 1)) return null
  const last = rows[rows.length - 1]
  const verdict = LAST[last.resultKey]
  return Card({ title: `Ish yoʻli (${rows.length} instansiya)` },
    Timeline(rows.map((o) => h('button', { type: 'button', class: `chain__step${o.pdfId === currentPdfId ? ' chain__step--here' : ''}`, on: { click: () => go({ name: 'order', key: o.pdfId, case: o.caseNumber }) } },
      h('span', { class: 'chain__what' }, o.instanceWord),
      o.resultWord ? OutcomePill(o.resultTone, o.resultWord) : h('span', { class: 'muted small' }, 'Natija maʼlum emas'),
      o.court ? h('span', { class: 'muted small chain__court' }, d(o.court)) : null))),
    verdict ? h('p', { class: 'muted small hint' }, verdict) : null)
}
