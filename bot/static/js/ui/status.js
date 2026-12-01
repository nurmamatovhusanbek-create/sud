// What a court status or a bill status MEANS, as one of five kinds (see kit/feedback.js Status). Words stay the court's own.
import { Status } from './components.js'
import { d } from '../core/text.js'

// What a court's status says, in ONE word per meaning (the courts write the same thing many ways: «Якунланган», «Yakunlangan (Ijro varaqa bilan)» …); the colour follows the meaning.
// A text nobody has taught us keeps its own words (in Latin) and the neutral «live» kind.
const COURT = [
  [/якунланган|yakunlan/i, 'done', 'Yakunlangan'],
  [/тугатилган|tugatil/i, 'done', 'Tugatilgan'],
  [/ўтказилган|otkazilgan|oʻtkazilgan/i, 'done', 'Oʻtkazilgan'],
  [/иш юритувда|кўрилмоқда|кўриб чиқилмоқда|jarayon|ish yurit|ko.rilmoqda|ko.rib/i, 'live', 'Koʻrilmoqda'],
  [/тайинланган|tayinlangan/i, 'live', 'Tayinlangan'],
  [/тўхтатил|to.xtatil/i, 'hold', 'Toʻxtatilgan'],
  [/кечиктир|kechiktir/i, 'hold', 'Kechiktirilgan'],
  [/бекор|bekor/i, 'void', 'Bekor qilingan'],
  [/рад|rad/i, 'void', 'Rad etilgan'],
]
/** { tone, word, known }: the one word and kind for a court's status text */
export function courtStatusOf(text) {
  const hit = COURT.find(([re]) => re.test(text || ''))
  return hit ? { tone: hit[1], word: hit[2], known: true } : { tone: 'live', word: d(text), known: false }
}
export function CourtStatus(text) {
  const s = courtStatusOf(text)
  return Status(s.tone, s.word)
}

/** an outcome as a status pill: «rad etildi» in rose, «qanoatlantirildi» in green … (the server's `resultTone`/`resultWord`, or an outcome found in a text) */
export const OutcomePill = (tone, word) => Status(tone || 'void', word)

const BILL = { PAID: ['Toʻlangan', 'done'], USED: ['Ishlatilgan', 'done'], CREATED: ['Yaratilgan', 'live'], OVERDUE: ['Muddati oʻtgan', 'bad'], SENT_TO_MIB: ['MIBga yuborilgan', 'bad'], CANCELED: ['Bekor qilingan', 'void'], CANCELLED: ['Bekor qilingan', 'void'], EXPIRED: ['Muddati tugagan', 'void'] }
export const billWord = (s) => BILL[s]?.[0] || s || ''
export const BillStatus = (s) => Status(BILL[s]?.[1] || 'live', billWord(s))
