/**
 * «Avtomatik yuklash jadvali»: the pure rules of the timed download of order files (the timer is `lib/public-orders/download-schedule`).
 *
 * The idea: work in RUNS, not in one endless stretch. A run downloads up to `perRun` orders and ends when they are done or `maxRunMinutes` have passed, then the
 * app RESTS for `restMinutes`, then the next run starts. Why rests, from what the code and the site's behaviour show (not measured on the live site from the
 * sandbox): every file costs a captcha session and the site's firewall judges BURSTS (a block lasts 15 minutes and each request during it lengthens it; after
 * refused captchas the loader itself rests 30 minutes); a steady crawl for 50 hours is the pattern a firewall and a captcha scorer notice, and a rest of at least
 * 30 minutes lets the loader's own 30-minute pause run out between runs. A run that goes badly (the site refuses, or nothing downloads) doubles the next rest, and
 * three bad runs in a row stop the schedule until a person looks (no captchas burnt overnight on a closed door).
 */
import { PUBLIC_COURT_TYPES, type PublicCourtType } from './public-orders'

export interface ScheduleConfig {
  enabled: boolean
  /** at most this many orders in one run */
  perRun: number
  /** a run ends after this long even if the orders are not all done */
  maxRunMinutes: number
  /** the rest between two runs */
  restMinutes: number
  /** optional daily hours (`HH:MM`, this computer's clock) the schedule may start a run in; both empty = any time. `from > to` crosses midnight (22:00–07:00). */
  dailyFrom: string
  dailyTo: string
  /** after the app is (re)started the schedule goes on by itself (true), or waits for a click («Hozir boshlash», «Yoqish», «Saqlash») before its first run (false, the default: opening the app never starts downloads) */
  resumeOnLaunch: boolean
  /** optional: only this court type / instance (as in Qarorlar's filters) */
  courtType: '' | PublicCourtType
  instance: '' | 'FIRST' | 'APPEAL' | 'CASSATION' | 'INSPECTION'
}

/** a timed run that reached its time ends with a note that starts like this, so the schedule can tell «time is up» from «the site refused» */
export const TIME_UP_NOTE = 'Jadval vaqti tugadi'

/** what one order takes: the captcha session (about 3-6 s), the download, the loader's 2 s gap and the 4 s rest after it; the job's own estimate uses the same sum */
export const SECONDS_PER_ORDER = 12

export const DEFAULT_SCHEDULE: ScheduleConfig = { enabled: false, perRun: 400, maxRunMinutes: 120, restMinutes: 30, dailyFrom: '', dailyTo: '', resumeOnLaunch: false, courtType: '', instance: '' }

export const SCHEDULE_PRESETS: Array<{ key: string; label: string; hint: string; perRun: number; maxRunMinutes: number; restMinutes: number }> = [
  { key: 'careful', label: 'Ehtiyotkor', hint: 'sayt tez bloklasa', perRun: 250, maxRunMinutes: 90, restMinutes: 45 },
  { key: 'balanced', label: 'Muvozanatli', hint: 'tavsiya etiladi', perRun: 400, maxRunMinutes: 120, restMinutes: 30 },
  { key: 'faster', label: 'Tezroq', hint: 'sayt bloklamagan boʻlsa', perRun: 600, maxRunMinutes: 120, restMinutes: 20 },
]

export const SCHEDULE_LIMITS = { perRun: [10, 2000], maxRunMinutes: [10, 480], restMinutes: [5, 720] } as const
/** an order that failed in a run is left out of the next runs for this long (a refused or removed order at the head of the list would otherwise be retried, and burn captchas, every run) */
export const RETRY_AFTER_HOURS = 12
/** a run that goes badly this many times in a row stops the schedule */
export const MAX_BAD_RUNS = 3
/** the rest is doubled after each bad run, up to this many times (×8) */
export const MAX_REST_DOUBLINGS = 3

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/
const INSTANCES = ['', 'FIRST', 'APPEAL', 'CASSATION', 'INSPECTION']

const intIn = (v: unknown, [lo, hi]: readonly [number, number]): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) && Math.trunc(n) >= lo && Math.trunc(n) <= hi ? Math.trunc(n) : null
}

export function validateSchedule(raw: unknown): { ok: true; value: ScheduleConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Jadval notoʻgʻri' }
  const r = raw as Record<string, unknown>
  const perRun = intIn(r.perRun, SCHEDULE_LIMITS.perRun)
  const maxRunMinutes = intIn(r.maxRunMinutes, SCHEDULE_LIMITS.maxRunMinutes)
  const restMinutes = intIn(r.restMinutes, SCHEDULE_LIMITS.restMinutes)
  if (perRun === null) return { ok: false, error: `Bir yurishdagi qarorlar soni ${SCHEDULE_LIMITS.perRun[0]}–${SCHEDULE_LIMITS.perRun[1]} oraligʻida boʻlsin` }
  if (maxRunMinutes === null) return { ok: false, error: `Bir yurish davomiyligi ${SCHEDULE_LIMITS.maxRunMinutes[0]}–${SCHEDULE_LIMITS.maxRunMinutes[1]} daqiqa boʻlsin` }
  if (restMinutes === null) return { ok: false, error: `Dam olish ${SCHEDULE_LIMITS.restMinutes[0]}–${SCHEDULE_LIMITS.restMinutes[1]} daqiqa boʻlsin` }
  const from = typeof r.dailyFrom === 'string' ? r.dailyFrom.trim() : ''
  const to = typeof r.dailyTo === 'string' ? r.dailyTo.trim() : ''
  if ((from === '') !== (to === '')) return { ok: false, error: 'Kunlik soatlar: ikkalasini ham kiriting yoki ikkalasini ham boʻsh qoldiring' }
  if (from && (!HHMM.test(from) || !HHMM.test(to))) return { ok: false, error: 'Soat SS:DD koʻrinishida boʻlsin (masalan 22:00)' }
  if (from && from === to) return { ok: false, error: 'Kunlik soatlarning boshi va oxiri bir xil boʻlmasin' }
  const court = typeof r.courtType === 'string' ? r.courtType : ''
  if (court !== '' && !(PUBLIC_COURT_TYPES as readonly string[]).includes(court)) return { ok: false, error: 'Sud turi notoʻgʻri' }
  const instance = typeof r.instance === 'string' ? r.instance : ''
  if (!INSTANCES.includes(instance)) return { ok: false, error: 'Instansiya notoʻgʻri' }
  return { ok: true, value: { enabled: r.enabled === true, perRun, maxRunMinutes, restMinutes, dailyFrom: from, dailyTo: to, resumeOnLaunch: r.resumeOnLaunch === true, courtType: court as ScheduleConfig['courtType'], instance: instance as ScheduleConfig['instance'] } }
}

const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/**
 * Is a run allowed to START at `now` (a local-time Date)? `closesAt` = when today's hours end (a run is cut there), `opensAt` = when they next open.
 * With no hours set it is always open.
 */
export function dailyWindow(cfg: Pick<ScheduleConfig, 'dailyFrom' | 'dailyTo'>, now: Date): { open: boolean; closesAt: number | null; opensAt: number | null } {
  if (!cfg.dailyFrom || !cfg.dailyTo) return { open: true, closesAt: null, opensAt: null }
  const from = minutesOf(cfg.dailyFrom)
  const to = minutesOf(cfg.dailyTo)
  const at = (minutes: number, dayOffset: number): number => {
    const d = new Date(now)
    d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0)
    d.setDate(d.getDate() + dayOffset)
    return d.getTime()
  }
  const cur = now.getHours() * 60 + now.getMinutes()
  const wraps = from > to
  const open = wraps ? cur >= from || cur < to : cur >= from && cur < to
  if (open) {
    // it closes at `to` today, or (when the hours cross midnight and it is evening already) tomorrow
    const closesAt = wraps && cur >= from ? at(to, 1) : at(to, 0)
    return { open: true, closesAt, opensAt: null }
  }
  return { open: false, closesAt: null, opensAt: cur < from ? at(from, 0) : at(from, 1) }
}

/** the rest after a run: `restMinutes`, doubled for each bad run in a row (up to ×8) */
export const restAfter = (restMinutes: number, badRuns: number): number => restMinutes * 2 ** Math.min(Math.max(0, badRuns), MAX_REST_DOUBLINGS)

export interface ScheduleEstimate {
  /** how long one full run takes (it ends at `maxRunMinutes` at the latest) */
  runMinutes: number
  /** orders in one run, given the time cap */
  perRunReal: number
  runs: number
  /** from the first run's start to the last run's end, in hours */
  totalHours: number
  perDay: number
}

/** how long `pending` orders take under this schedule (a rough guide at `SECONDS_PER_ORDER` per order, with no bad runs) */
export function estimateSchedule(cfg: Pick<ScheduleConfig, 'perRun' | 'maxRunMinutes' | 'restMinutes'>, pending: number): ScheduleEstimate {
  const byTime = Math.floor((cfg.maxRunMinutes * 60) / SECONDS_PER_ORDER)
  const perRunReal = Math.max(1, Math.min(cfg.perRun, byTime))
  const runMinutes = Math.ceil((perRunReal * SECONDS_PER_ORDER) / 60)
  const runs = Math.max(0, Math.ceil(pending / perRunReal))
  const cycle = runMinutes + cfg.restMinutes
  const totalHours = runs ? (runs * runMinutes + (runs - 1) * cfg.restMinutes) / 60 : 0
  return { runMinutes, perRunReal, runs, totalHours: Math.round(totalHours * 10) / 10, perDay: Math.round((perRunReal * 1440) / cycle) }
}

export type SchedulePhase = 'off' | 'waiting' | 'running' | 'resting' | 'blocked' | 'finished'

export interface ScheduleRunSummary {
  at: number
  minutes: number
  ok: number
  problems: number
  /** the run ended because of trouble (the site refused, or nothing could be downloaded) */
  bad: boolean
  note: string
}

export interface ScheduleState {
  phase: SchedulePhase
  /** a sentence for the person: what it is doing or waiting for */
  note: string
  runStartedAt: number
  runUntil: number
  restUntil: number
  /** when the next run may start (rest over and hours open), 0 = not known */
  nextRunAt: number
  runs: number
  okTotal: number
  badRuns: number
  last: ScheduleRunSummary | null
  /** how many orders are still not downloaded (matching the schedule's filters); null = not counted yet */
  pending: number | null
  /** orders left out for now because they failed in a recent run (they are tried again after `RETRY_AFTER_HOURS`) */
  skipped: number
}

export const IDLE_SCHEDULE_STATE: ScheduleState = { phase: 'off', note: '', runStartedAt: 0, runUntil: 0, restUntil: 0, nextRunAt: 0, runs: 0, okTotal: 0, badRuns: 0, last: null, pending: null, skipped: 0 }

/** what the app tells the bot about the schedule (a few numbers and a short sentence: the bot shows it in /status and warns the owner when it is blocked) */
export interface ScheduleBrief {
  phase: SchedulePhase
  note: string
  pending: number | null
  okTotal: number
  runs: number
  badRuns: number
  /** epoch ms of the next run, 0 = not known */
  nextRunAt: number
}

export function scheduleBrief(cfg: Pick<ScheduleConfig, 'enabled'>, st: ScheduleState): ScheduleBrief {
  return { phase: cfg.enabled ? st.phase : 'off', note: cfg.enabled ? st.note.slice(0, 200) : '', pending: st.pending, okTotal: st.okTotal, runs: st.runs, badRuns: st.badRuns, nextRunAt: cfg.enabled ? st.nextRunAt : 0 }
}
