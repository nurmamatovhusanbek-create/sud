import { h } from '../ui/h.js'
import { icon } from '../ui/icons.js'
import { Button, Callout, Card, Hero, Kv, List, Parties, Row, SectionLabel, Tabs, Timeline } from '../ui/components.js'
import { BillStatus, billWord, CourtStatus, courtStatusOf, OutcomePill } from '../ui/status.js'
import { outcomeOf } from '../core/outcome.js'
import { api } from '../core/api.js'
import { go, remember } from '../core/router.js'
import { dmy, dmyKey, has, money, todayKey } from '../core/format.js'
import { d } from '../core/text.js'
import { companyTitle, courtName, ROLE, TopBar } from './common.js'
import { orderRow } from './orders.js'
import { partiesCard } from './order.js'

/** the company's own name on the button that opens it (cut short), else its STIR */
const shortName = (c) => { const n = d(c.companyName); return n ? (n.length > 26 ? `${n.slice(0, 25).trimEnd()}…` : n) : `STIR ${c.tin}` }

const INSTANCE = { first: '1-instansiya', appellate: 'Apellyatsiya', cassation: 'Kassatsiya', inspection: 'Taftish' }

function hearing(x) {
  return [h('div', {}, h('b', { class: 'mono' }, x.date || ''), ' ', x.time || ''),
    h('div', {}, CourtStatus(x.status)),
    has(x.postponementReason) && h('div', { class: 'muted small' }, 'Sabab: ', d(x.postponementReason)),
    has(x.courtroom) && h('div', { class: 'muted small' }, 'Zal: ', d(x.courtroom))]
}

/** «Natija»: a known outcome is ONE word with its colour (every spelling of «rad etildi» alike); an unknown text stays as the court wrote it */
function outcomeKv(text) {
  if (!has(text)) return null
  const o = outcomeOf(text)
  return o ? h('div', { class: 'kv' }, h('span', { class: 'kv__k' }, 'Natija'), h('span', { class: 'kv__v' }, OutcomePill(o.tone, o.word))) : Kv('Natija', text)
}

function instance(title, ins) {
  if (!ins || typeof ins !== 'object') return null
  const dec = ins.decision && typeof ins.decision === 'object' ? ins.decision : null
  const docs = ins.documents || []
  return Card({ title },
    Kv('Sud', ins.court), Kv('Sudya', ins.judge), Kv('Shikoyat qiluvchi', ins.appellant),
    (ins.hearings || []).length > 0 && Timeline(ins.hearings.map(hearing)),
    dec && h('div', { class: 'stack' }, h('div', { class: 'section-label' }, 'Qaror'),
      Kv('Sana', dec.date), outcomeKv(dec.text || dec.type), Kv('Undirilgan summa', dec.awardedAmount), Kv('Davlat boji', dec.stateDutyRecovered), Kv('Ijro sanasi', dec.enforcedDate), Kv('Apellyatsiya muddati', dec.appealDeadline)),
    docs.length > 0 && h('div', {}, h('div', { class: 'section-label' }, `Hujjatlar (${docs.length})`), ...docs.slice(0, 20).map((x) => Kv(x.date || x.type || '', x.name || x.title || x.type || ''))))
}

const ORDER = ['first', 'appellate', 'cassation', 'inspection']
const KEYS = { first: 'firstInstance', appellate: 'appellate', cassation: 'cassation', inspection: 'inspection' }

/** the first hearing from today on, over every instance (a past hearing that is still «scheduled» is not «next») */
function nextHearing(detail, row) {
  const today = todayKey()
  const all = ORDER.flatMap((k) => (detail[KEYS[k]]?.hearings || []).map((x) => ({ ...x, instance: INSTANCE[k] })))
  const upcoming = all.filter((x) => dmyKey(x.date) >= today).sort((a, b) => dmyKey(a.date) - dmyKey(b.date))[0]
  if (upcoming) return upcoming
  if (row && dmyKey(row.hearingDate) >= today) return { date: row.hearingDate, time: row.hearingTime }
  return null
}

/** a case that is in no company's list of the backup but has published orders: its number, court, parties (when the app found them) and its orders */
function ordersOnlyScreen(num, found) {
  const first = found.rows[0]
  const parties = found.rows.find((o) => o.parties?.length > 0)?.parties
  return h('div', { class: 'screen stack' },
    TopBar(),
    Hero({ caption: `${courtName(first.courtType)} ish`, id: num }),
    Card({}, h('p', { class: 'muted small' }, 'Bu ish hech bir kuzatuvdagi kompaniyaning roʻyxatida yoʻq: faqat eʼlon qilingan qarorlari orqali maʼlum, shuning uchun batafsil maʼlumot (holat, majlislar) zaxirada yoʻq.')),
    partiesCard(parties),
    SectionLabel(`Qarorlar (${found.rows.length})`), List(...found.rows.map((o) => orderRow(o, { withCase: false }))))
}

export async function caseScreen(route, { signal }) {
  // the orders are a second, softer question: a case screen never fails because the orders could not be read
  const [got, found] = await Promise.all([
    api.caseOf(route.key, { signal }).then((j) => ({ c: j.case }), (e) => ({ e })),
    api.orders({ case: route.key }, { signal }).then((j) => j.orders).catch((e) => { if (e?.name === 'AbortError') throw e; return null }),
  ])
  if (got.e) {
    if (got.e?.name === 'AbortError') throw got.e
    // a case no company's list holds (it is only a party in the published orders: typically the defendant) is still known from its ORDERS: show those, not a dead end
    if (found?.rows?.length > 0 && /zaxirada yo/.test(got.e.message || '')) return ordersOnlyScreen(route.key, found)
    throw got.e
  }
  const c = got.c
  const detail = c.detail || {}
  const g = detail.general
  const row = c.row
  const status = g?.caseStatus || row?.caseStatus
  const bills = c.bills || []
  const total = bills.reduce((a, b) => a + (Number(b.amount) || 0), 0)
  // a copy icon; after a copy two ticks for five seconds, then the icon again
  const copy = h('button', { type: 'button', class: 'iconbtn copybtn', 'aria-label': 'Ish raqamini nusxalash' }, icon('copy', 20))
  let reset = 0
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(c.num) } catch { return /* not allowed here: nothing was copied, so no tick */ }
    copy.replaceChildren(icon('checks', 20))
    copy.setAttribute('aria-label', 'Nusxalandi')
    copy.dataset.done = '1'
    clearTimeout(reset)
    reset = setTimeout(() => { copy.replaceChildren(icon('copy', 20)); copy.setAttribute('aria-label', 'Ish raqamini nusxalash'); delete copy.dataset.done }, 5000)
  })
  const next = nextHearing(detail, row)
  const side = g || row
  const instances = ORDER.filter((k) => detail[KEYS[k]] && typeof detail[KEYS[k]] === 'object')
  const tab = instances.includes(route.tab) ? route.tab : instances.at(-1)

  // switching the instance redraws only the instance card (the page, its orders and receipts stay)
  let shown = tab
  const instTabs = h('div', {})
  const instPane = h('div', {})
  const drawInst = () => {
    instTabs.replaceChildren(instances.length > 1 ? Tabs(instances.map((k) => ({ value: k, label: INSTANCE[k] })), shown, (v) => { if (v === shown) return; shown = v; remember({ name: 'case', key: c.num, tab: v }); drawInst() }) : '')
    instPane.replaceChildren(shown ? instance(INSTANCE[shown], detail[KEYS[shown]]) : '')
  }
  drawInst()

  return h('div', { class: 'screen stack' },
    TopBar(c.tin ? Button({ label: `${shortName(c)} ›`, size: 'small', onClick: () => go({ name: 'company', key: c.tin }) }) : null),
    Hero({ caption: `${courtName(c.court)} ish`, id: c.num, line: `20${c.year} yilda roʻyxatga olingan`, aside: copy }, status && h('div', { class: 'screen__status' }, CourtStatus(status))),
    next && Callout('Navbatdagi majlis', [next.date, next.time].filter(has).join(' '), next.instance),
    c.role && h('p', { class: 'sideline' }, h('b', {}, `${companyTitle({ name: c.companyName, tin: c.tin })} — ${ROLE[c.role]}`), ` · qarshi tomon: ${d(c.counterparty)}`),
    side && Parties({ role: 'Daʼvogar', name: d(side.plaintiff) || '—', tin: g?.plaintiffTin, mine: c.role === 'plaintiff' }, { role: 'Javobgar', name: d(side.defendant) || '—', tin: g?.defendantTin, mine: c.role === 'defendant' }),
    g ? Card({ title: 'Umumiy' }, status && !courtStatusOf(status).known ? null : status && d(status) !== courtStatusOf(status).word ? Kv('Holat', status) : null, Kv('Turi', g.caseType), Kv('Daʼvo predmeti', g.claimSubject), Kv('Daʼvo summasi', g.claimAmount), Kv('Davlat boji', g.stateDuty), Kv('Sud', g.court), Kv('Hudud', g.region), Kv('Sudya', g.judge), Kv('Kotib', g.secretary), Kv('Joriy instansiya', INSTANCE[g.currentInstance] || g.currentInstance), Kv('Ariza sanasi', g.applicationDate), Kv('Ish qoʻzgatilgan', g.initiatedDate), Kv('Muddat', g.deadlineDate), Kv('Uchinchi shaxs', g.thirdParty), Kv('Vakil', g.representative), Kv('Prokuror', g.prosecutor))
      : row ? Card({ title: 'Umumiy (sud roʻyxatidan)' }, Kv('Turi', row.caseType), Kv('Daʼvo summasi', row.claimAmount), Kv('Sud', row.courtName), Kv('Sudya', row.judge), Kv('Ariza sanasi', row.dateFiled), outcomeKv(row.result))
        : Card({}, h('p', { class: 'muted small' }, 'Batafsil maʼlumot zaxirada yoʻq: bu ish faqat kvitansiyalar orqali maʼlum. Ilovada kompaniya ishlari yangilanganda zaxiraga tushadi.')),
    instances.length > 0 && [
      instTabs, instPane],
    found && (found.rows.length > 0
      ? [SectionLabel(`Qarorlar (${found.rows.length})`), List(...found.rows.map((o) => orderRow(o, { withCase: false })))]
      : found.check ? h('p', { class: 'muted small hint' }, `Qaror eʼlon qilinmagan: ilova ${dmy(found.check)} da tekshirgan.`) : null),
    bills.length > 0 && [SectionLabel(`Kvitansiyalar (${bills.length}) · jami ${money(total)}`),
      List(...bills.map((b) => Row({ icon: 'bill', title: b.number, sub: `${d(b.cat)} · ${money(b.amount)} · ${billWord(b.status)}`, onOpen: () => go({ name: 'bill', key: b.number }) })))])
}
