// ONE outcome of an order or a case, whatever the spelling it came in: `REFUSED`, `CASSATION_REFUSED`, «Даъво рад этилди» and «rad etildi» are all «Rad etildi» (always written with a capital). The word is shown, the
// tone colours it (the status kinds of ui/status.js), the key is what the Qarorlar filter sends. The same rules, in the same order, as the bot's `orders::outcome` (src/orders.rs); both
// are tested against ONE table of spellings (bot/tests/fixtures/outcomes.json). The instance (kassatsiya, apellyatsiya) is not part of the outcome.
import { d } from './text.js'

export const OUTCOMES = {
  fulfilled: { key: 'fulfilled', word: 'Qanoatlantirildi', tone: 'done' },
  partial: { key: 'partial', word: 'Qisman qanoatlantirildi', tone: 'hold' },
  rejected: { key: 'rejected', word: 'Rad etildi', tone: 'bad' },
  unchanged: { key: 'unchanged', word: 'Oʻzgarishsiz qoldirildi', tone: 'void' },
  changed: { key: 'changed', word: 'Oʻzgartirildi', tone: 'live' },
  cancelled: { key: 'cancelled', word: 'Bekor qilindi', tone: 'void' },
  returned: { key: 'returned', word: 'Qaytarildi', tone: 'void' },
  unconsidered: { key: 'unconsidered', word: 'Koʻrmasdan qoldirildi', tone: 'void' },
  joined: { key: 'joined', word: 'Birlashtirildi', tone: 'void' },
  ended: { key: 'ended', word: 'Tugatildi', tone: 'void' },
}

/** the outcome a result stands for (the site's enum or the court's words, either script), or null for a value nobody has taught us */
export function outcomeOf(text) {
  const t = d(text).toLowerCase().replace(/_/g, ' ')
  if (!t.trim()) return null
  const has = (...xs) => xs.some((x) => t.includes(x))
  const key = has('qisman', 'partial') ? 'partial'
    : has('qanoatlantirilma', 'not satisf', 'not fulfil', 'rad et', 'rad qil', 'refus', 'reject', 'dismiss') ? 'rejected'
    : has('qanoatlantir', 'fulfil', 'satisf') ? 'fulfilled'
    : has('zgarishsiz', 'unchanged') ? 'unchanged'
    : has('zgartir', 'changed') ? 'changed'
    : has('bekor', 'cancel') ? 'cancelled'
    : has('qaytar', 'return') ? 'returned'
    : has('rmasdan', 'unconsidered') ? 'unconsidered'
    : has('birlashtir', 'joined') ? 'joined'
    : has('tugat', 'ended', 'terminat', 'stopped') ? 'ended'
    : null
  return key ? OUTCOMES[key] : null
}
