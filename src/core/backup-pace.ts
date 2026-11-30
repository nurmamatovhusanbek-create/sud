/**
 * How fast the backup may send pieces to a Telegram channel. Telegram allows about 20 messages a minute in a channel (3 s apart) and answers a faster sender with
 * «429 retry after N», sometimes for minutes. The gap between two pieces is therefore LEARNED and REMEMBERED between backups: it starts at the quick 1.1 s, a flood
 * answer sets it to the safe 3.2 s, and every calm backup that sent a meaningful number of pieces eases it back by 15 % (never below 1.1 s), so the next backup does
 * not walk into the same wall again and wait out `retry_after` before it learns what the last one already knew.
 */
export const GAP_MIN_MS = 1100
export const GAP_SAFE_MS = 3200
/** a backup that sent fewer pieces than this says nothing about the limit */
export const GAP_MIN_SAMPLE = 20

export function nextGap(prev: number, floods: number, sent: number): number {
  const p = Number.isFinite(prev) ? Math.min(Math.max(Math.round(prev), GAP_MIN_MS), GAP_SAFE_MS) : GAP_MIN_MS
  if (floods > 0) return GAP_SAFE_MS
  if (sent >= GAP_MIN_SAMPLE) return Math.max(GAP_MIN_MS, Math.round(p * 0.85))
  return p
}
