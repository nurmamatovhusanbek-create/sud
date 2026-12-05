import 'server-only'
import { getDb } from './db'
import { ocrEngine, ocrFailure, ocrPredict } from './captcha-ocr'
import type { OcrReading } from '@/core/captcha-ocr'

/**
 * The GATE of the local captcha reader (the reading itself is lib/captcha-ocr): when it may answer on its own, and when it must stop.
 *
 *  1. SHADOW. At first the reader only WATCHES: for every picture it reads, the model reads it too, and once the site has accepted the model's answer the two are
 *     compared. This costs the model calls the reader is meant to save, but only until there is evidence.
 *  2. LIVE. After `MIN_SHADOW` comparisons with at least `GO_LIVE` of them right, the reader sends its own answer first. A wrong answer is cheap (the site
 *     refuses it, the next picture is asked for) and the model is still the fallback, so the bar is «clearly better than nothing», not «perfect».
 *  3. BRAKES, because the site's reaction to wrong answers is not known:
 *      - after ONE refusal in a token request the rest of that request goes to the model (the caller does this);
 *      - at most `HOURLY_CAP` refused local answers in any hour: past that the reader is paused until the hour has passed;
 *      - `STREAK` refusals in a row (a sudden change in the pictures, or a sign the site is unhappy) pause it for `PAUSE_MS`;
 *      - if fewer than `LIVE_FLOOR` of its last 20 or more live answers were accepted, it drops back to SHADOW and has to qualify again.
 *     A paused or demoted reader costs nothing: the model answers as it did before the reader existed.
 */

export const MIN_SHADOW = 40 // comparisons with the model's accepted answers before the reader may go live
export const GO_LIVE = 0.55 // share of those the reader must have right
export const LIVE_FLOOR = 0.4 // below this share of accepted live answers it drops back to shadow
export const LIVE_MIN = 20 // live answers needed before that judgement
export const HOURLY_CAP = 20 // refused local answers per hour
/** … for a reader that has proven itself (at least 80 % of its comparisons or live answers right): the owner's log showed ≈ 92 % accepted, and 20 refusals an hour was reached after ~250 orders, which made a download wait for the model's quota (up to a day) although the reader could go on */
export const HOURLY_CAP_PROVEN = 80
export const PROVEN_SHARE = 0.8
/** … and a proven reader may be refused up to this share of its answers of the last hour (≈ 8 % are refused in the field): with several download lanes a fixed count was reached in an hour and every lane fell back to the model's quota */
export const PROVEN_REFUSAL_SHARE = 0.2
export const STREAK = 5 // refusals in a row that pause it
export const PAUSE_MS = 30 * 60 * 1000
const HOUR = 60 * 60 * 1000
const SHADOW_WINDOW = 200
const LIVE_WINDOW = 50
const META = 'captcha_reader'

interface State {
  shadow: number[] // 1 = the reader's answer equalled the accepted one; the last SHADOW_WINDOW
  live: number[] // 1 = a live answer was accepted by the site; the last LIVE_WINDOW
  liveOn: boolean
  refused: number[] // timestamps of refused live answers (the last hour matters)
  streak: number // refusals in a row
  pausedUntil: number
  /** live answers per minute over the last hour: `m` = minute, `n` = answers, the refused ones are in `refused` */
  mins: { m: number; n: number }[]
}

const fresh = (): State => ({ shadow: [], live: [], liveOn: false, refused: [], streak: 0, pausedUntil: 0, mins: [] })

function readState(): State {
  try {
    const r = getDb().prepare('SELECT v FROM meta WHERE k = ?').get(META) as { v: string } | undefined
    const j = r ? (JSON.parse(String(r.v)) as Partial<State>) : {}
    const nums = (x: unknown): number[] => (Array.isArray(x) ? x.filter((n) => typeof n === 'number') : [])
    return { shadow: nums(j.shadow), live: nums(j.live), liveOn: !!j.liveOn, refused: nums(j.refused), streak: Number(j.streak) || 0, pausedUntil: Number(j.pausedUntil) || 0, mins: Array.isArray(j.mins) ? j.mins.filter((x) => x && typeof x.m === 'number' && typeof x.n === 'number') : [] }
  } catch {
    return fresh()
  }
}

function writeState(s: State): void {
  try {
    getDb().prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(META, JSON.stringify(s))
  } catch {
    /* ignore */
  }
}

const rate = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const recent = (s: State, now: number): number[] => s.refused.filter((t) => now - t < HOUR)
/** how many refused answers an hour this reader may cause: the proven ones are allowed more */
const proven = (s: State): boolean => (s.live.length >= LIVE_MIN && rate(s.live) >= PROVEN_SHARE) || (s.shadow.length >= MIN_SHADOW && rate(s.shadow) >= PROVEN_SHARE)
const answersLastHour = (s: State, now: number): number => s.mins.filter((x) => now - x.m * 60_000 < HOUR).reduce((a, x) => a + x.n, 0)
const capFor = (s: State, now: number): number => (proven(s) ? Math.max(HOURLY_CAP_PROVEN, Math.ceil(answersLastHour(s, now) * PROVEN_REFUSAL_SHARE)) : HOURLY_CAP)

/** can the reader run at all on this computer (the model file and its runtime loaded)? */
export const readerAvailable = async (): Promise<boolean> => !!(await ocrEngine())

/** The reader's reading of a picture (null when it cannot read it or cannot run). Never throws. */
export const readLocal = (pngBase64: string): Promise<OcrReading | null> => ocrPredict(pngBase64)

/** may the reader send its own answer now */
export function mayAnswer(now = Date.now()): boolean {
  const s = readState()
  return s.liveOn && now >= s.pausedUntil && recent(s, now).length < capFor(s, now)
}

/**
 * The model's quota is used up (every reader out of its DAILY quota): the alternative to the local reader is NOTHING, so it may answer even before it has proven itself
 * (the shadow stage needs the model's answers to compare with, and there are none now). The brakes stay: not while paused, not past the hourly cap of refused answers.
 * About two in three of its answers are right, and each refusal only costs a fresh picture.
 */
export function mayAnswerWithoutModel(now = Date.now()): boolean {
  const s = readState()
  return now >= s.pausedUntil && recent(s, now).length < capFor(s, now)
}

/**
 * When `mayAnswerWithoutModel` becomes true again: 0 when it is true now, else the later of the end of the pause and the moment the hourly count of refused answers drops under its cap.
 * The download job waits for THIS (minutes) while the model's quota is out, not for the quota's own time (hours): the reader goes on by itself.
 */
export function readerRestUntil(now = Date.now()): number {
  const s = readState()
  const r = recent(s, now).sort((a, b) => a - b)
  const cap = capFor(s, now)
  const capAt = r.length >= cap ? r[r.length - cap]! + HOUR : 0
  const at = Math.max(s.pausedUntil, capAt)
  return at > now ? at : 0
}

/** SHADOW: the reader's answer was compared with the answer the site accepted. May switch the reader live. */
export function recordShadow(correct: boolean): void {
  const s = readState()
  s.shadow = [...s.shadow, correct ? 1 : 0].slice(-SHADOW_WINDOW)
  if (!s.liveOn && s.shadow.length >= MIN_SHADOW && rate(s.shadow) >= GO_LIVE) {
    s.liveOn = true
    s.live = []
    s.streak = 0
    console.log(`[captcha] local reader is LIVE: ${s.shadow.length} comparisons, ${Math.round(rate(s.shadow) * 100)} % right`)
  }
  writeState(s)
}

/** LIVE: the reader's own answer was accepted (true) or refused (false) by the site. Applies the brakes. */
export function recordLive(accepted: boolean, now = Date.now()): void {
  const s = readState()
  s.live = [...s.live, accepted ? 1 : 0].slice(-LIVE_WINDOW)
  const minute = Math.floor(now / 60_000)
  const last = s.mins[s.mins.length - 1]
  if (last && last.m === minute) last.n++
  else s.mins.push({ m: minute, n: 1 })
  s.mins = s.mins.filter((x) => now - x.m * 60_000 < HOUR)
  if (accepted) {
    s.streak = 0
  } else {
    s.refused = [...recent(s, now), now]
    s.streak++
    if (s.streak >= STREAK) {
      s.pausedUntil = now + PAUSE_MS
      s.streak = 0
      console.error(`[captcha] local reader PAUSED for ${Math.round(PAUSE_MS / 60000)} min: ${STREAK} refused answers in a row`)
    }
  }
  if (s.liveOn && s.live.length >= LIVE_MIN && rate(s.live) < LIVE_FLOOR) {
    s.liveOn = false
    s.shadow = [] // it must prove itself again
    console.error(`[captcha] local reader dropped back to SHADOW: only ${Math.round(rate(s.live) * 100)} % of its last ${s.live.length} answers were accepted`)
  }
  writeState(s)
}

export interface ReaderStatus {
  mode: 'unavailable' | 'shadow' | 'live' | 'paused'
  /** why it cannot run, when it cannot */
  problem: string | null
  shadowReadings: number
  shadowAccuracy: number
  liveAnswers: number
  liveAccuracy: number
  /** refused live answers in the last hour, and the cap */
  refusedLastHour: number
  hourlyCap: number
  /** what must still happen before it can go live, in words */
  need: string[]
}

export async function readerStatus(now = Date.now()): Promise<ReaderStatus> {
  const engine = await ocrEngine()
  const s = readState()
  const refusedLastHour = recent(s, now).length
  const cap = capFor(s, now)
  const paused = now < s.pausedUntil || refusedLastHour >= cap
  const mode: ReaderStatus['mode'] = !engine ? 'unavailable' : !s.liveOn ? 'shadow' : paused ? 'paused' : 'live'
  const need: string[] = []
  if (engine && !s.liveOn) {
    if (s.shadow.length < MIN_SHADOW) need.push(`yana ${MIN_SHADOW - s.shadow.length} ta solishtirish kerak`)
    else if (rate(s.shadow) < GO_LIVE) need.push(`aniqligi ${Math.round(rate(s.shadow) * 100)} %: ${Math.round(GO_LIVE * 100)} % kerak`)
  }
  return {
    mode,
    problem: engine ? null : ocrFailure(),
    shadowReadings: s.shadow.length,
    shadowAccuracy: Math.round(rate(s.shadow) * 100),
    liveAnswers: s.live.length,
    liveAccuracy: Math.round(rate(s.live) * 100),
    refusedLastHour,
    hourlyCap: cap,
    need,
  }
}

export function resetReaderForTests(): void {
  try {
    getDb().prepare('DELETE FROM meta WHERE k = ?').run(META)
  } catch {
    /* ignore */
  }
}
