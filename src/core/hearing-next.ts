import { daysUntil } from './dates'

/** a hearing the court already held (by its status wording, either script) */
export function hearingDone(s: string | null | undefined): boolean {
  if (!s) return false
  return /ЎТКАЗИЛГАН|Якун|БЎЛИБ ЎТДИ|ўтказилган|yakun|bo'lib/i.test(s)
}

/**
 * The earliest hearing that has not been held AND is not in the past, from hearings already sorted by date. A past hearing still marked «scheduled» (postponed, status never
 * updated) is not «next», and neither is an entry with NO readable date (a «case opened» line): it used to count as today and showed as «Keyingi majlis - . -».
 */
export function pickUpcoming<T extends { date?: string; status?: string | null }>(sorted: T[], now: Date = new Date()): T | undefined {
  return sorted.find((h) => !hearingDone(h.status) && (daysUntil(h.date, now) ?? -1) >= 0)
}
