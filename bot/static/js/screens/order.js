// One court order: what the backup knows about it, «Botga yuborish» (the bot sends the PDF to this chat) or, when the file was never downloaded, «Yuklash»
// (asks the app, through the bot↔app link, to download it). The order is found among its case's orders, so the screen also lists the case's other instances.
import { h } from '../ui/h.js'
import { Button, Card, Hero, Kv, List, Row, SectionLabel } from '../ui/components.js'
import { api } from '../core/api.js'
import { go, rerender } from '../core/router.js'
import { can } from '../core/me.js'
import { dmy } from '../core/format.js'
import { d } from '../core/text.js'
import { CopyButton, courtName, TopBar } from './common.js'
import { OutcomePill } from '../ui/status.js'
import { orderRow } from './orders.js'

/**
 * After «Yuklash» the app downloads the file and the bot sends it to the chat; this page also notices: every 20 s (for up to 20 minutes, only while the page is
 * open) it asks whether the order is saved now and, when it is, draws the page again with «Botga yuborish». The router aborts `signal` when another screen opens.
 */
function watchDownload(o, signal) {
  let n = 0
  const tick = async () => {
    if (signal.aborted || ++n > 60) return
    try {
      const { orders } = await api.orders({ case: o.caseNumber }, { signal })
      if (orders.rows.some((x) => x.pdfId === o.pdfId && x.saved)) { rerender(); return }
    } catch (e) { if (e?.name === 'AbortError') return }
    setTimeout(tick, 20_000)
  }
  setTimeout(tick, 20_000)
}

/** a button that runs one request, shows what is happening and what came of it in the line under it (the person never presses twice) */
function Action({ label, busy, run }) {
  const note = h('p', { class: 'muted small hint', role: 'status', 'aria-live': 'polite' })
  const btn = Button({ label, block: true, variant: 'primary', onClick: async () => {
    if (btn.disabled) return
    btn.disabled = true
    note.textContent = busy
    try {
      const done = await run()
      note.textContent = done.message
      if (done.again) btn.disabled = false
    } catch (e) {
      note.textContent = e.message || 'Bajarilmadi'
      btn.disabled = false
    }
  } })
  return h('div', { class: 'stack' }, btn, note)
}

/** «Tomonlar»: who the plaintiff and the defendant are, with the STIR the app found; «≈» when it rests on a part of the name, «STIR aniqlanmadi» when none could be chosen. Null when the app has not looked at the case. */
export function partiesCard(parties) {
  if (!(parties?.length > 0)) return null
  const weak = (p) => ['partial', 'brand', 'liquidated'].includes(p.conf)
  return Card({ title: 'Tomonlar' }, ...parties.map((p) => h('div', { class: 'kv' }, h('span', { class: 'kv__k' }, p.roleWord),
    h('span', { class: 'kv__v' }, d(p.name), p.tin ? h('span', { class: 'kv__sub mono', title: weak(p) ? 'Nomi toʻliq mos emas: taxminiy' : undefined }, `STIR ${p.tin}${weak(p) ? ' ≈' : ''}`) : p.kind !== 'person' && (p.conf === 'ambiguous' || p.conf === 'none') ? h('span', { class: 'kv__sub' }, 'STIR aniqlanmadi') : null))))
}

export async function orderScreen(route, { signal }) {
  const { orders: set } = await api.orders({ case: route.case }, { signal })
  const o = set.rows.find((x) => x.pdfId === route.key)
  if (!o) return h('div', { class: 'screen stack' }, TopBar(), Card({}, h('p', { class: 'muted small' }, 'Bu qaror zaxirada topilmadi. Zaxira yangilangan boʻlishi mumkin.')))
  const others = set.rows.filter((x) => x.pdfId !== o.pdfId)
  // «Botga yuborish» needs «Qaror fayllari», «Yuklash» needs «Ilovadan soʻrash»; without it the line says so instead of a button that would be refused
  const action = o.saved
    ? (!can('files') ? h('p', { class: 'muted small hint' }, 'Faylni olish sizga ochilmagan. Admin ruxsat bersa, «Botga yuborish» chiqadi.') : Action({ label: 'Botga yuborish', busy: 'Yuborilmoqda…', run: async () => { await api.ordersSend(o.pdfId, { signal }); return { message: 'Qaror botning chatiga yuborildi: Telegramda botni oching.', again: true } } }))
    : (!can('ask') ? h('p', { class: 'muted small hint' }, 'Sud saytidan yuklashni soʻrash sizga ochilmagan.') : Action({ label: 'Yuklash', busy: 'Soʻralmoqda…', run: async () => { const r = await api.ordersDownload(o.pdfId, { signal }); if (r.status === 'queued' || r.status === 'joined' || r.status === 'recent') watchDownload(o, signal); return { message: r.message, again: r.status === 'saved' || r.status === 'full' || r.status === 'too_many' || r.status === 'not_linked' } } }))
  return h('div', { class: 'screen stack' },
    TopBar(Button({ label: 'Ish ›', size: 'small', onClick: () => go({ name: 'case', key: o.caseNumber }) })),
    Hero({ caption: `${o.instanceWord} · ${courtName(o.courtType)} ish`, id: o.caseNumber, aside: CopyButton(o.caseNumber, 'Ish raqamini') }, h('div', { class: 'screen__status' }, o.resultWord ? OutcomePill(o.resultTone, o.resultWord) : h('span', { class: 'hero__line' }, 'Natija maʼlum emas'))),
    Card({ title: o.saved ? 'Qaror fayli' : 'Qaror topilgan, fayl yuklanmagan' },
      Kv('Sud', d(o.court)), Kv('Sudya', d(o.judge)), Kv('Turkum', d(o.category)),
      o.saved && Kv('Hajmi', o.sizeLabel, { raw: true }), o.saved && o.savedAt > 1e11 && Kv('Yuklangan', dmy(o.savedAt), { raw: true }),
      action),
    partiesCard(o.parties),
    !o.saved && h('p', { class: 'muted small hint' }, 'Sud saytidan yuklashni ilova bajaradi (u yoqilgan va botga ulangan boʻlishi kerak). Yuklangach bot faylni oʻzi chatga yuboradi, bu sahifa ham yangilanib «Botga yuborish» chiqadi (sahifa ochiq tursa).'),
    others.length > 0 && [SectionLabel(`Shu ishning boshqa qarorlari (${others.length})`), List(...others.map((x) => orderRow(x, { withCase: false })))])
}
