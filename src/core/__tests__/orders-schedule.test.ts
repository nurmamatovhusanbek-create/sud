import { describe, expect, test } from 'bun:test'
import { dailyWindow, DEFAULT_SCHEDULE, estimateSchedule, IDLE_SCHEDULE_STATE, restAfter, scheduleBrief, SECONDS_PER_ORDER, validateSchedule } from '../orders-schedule'

describe('validateSchedule', () => {
  test('the default is valid and off', () => {
    const v = validateSchedule(DEFAULT_SCHEDULE)
    expect(v).toEqual({ ok: true, value: DEFAULT_SCHEDULE })
    expect(DEFAULT_SCHEDULE.enabled).toBe(false)
  })
  test('numbers as text are read; out-of-range and odd hours are refused', () => {
    expect(validateSchedule({ ...DEFAULT_SCHEDULE, perRun: '300', restMinutes: '45' })).toMatchObject({ ok: true, value: { perRun: 300, restMinutes: 45 } })
    expect(DEFAULT_SCHEDULE.resumeOnLaunch).toBe(false) // opening the app never starts downloads by itself
    expect(validateSchedule({ ...DEFAULT_SCHEDULE, resumeOnLaunch: true })).toMatchObject({ ok: true, value: { resumeOnLaunch: true } })
    expect(validateSchedule({ ...DEFAULT_SCHEDULE, resumeOnLaunch: 'yes' })).toMatchObject({ ok: true, value: { resumeOnLaunch: false } })
    for (const bad of [{ perRun: 5 }, { perRun: 99999 }, { maxRunMinutes: 1 }, { restMinutes: 0 }, { dailyFrom: '22:00' }, { dailyFrom: '25:00', dailyTo: '07:00' }, { dailyFrom: '08:00', dailyTo: '08:00' }, { courtType: 'X' }, { instance: 'Y' }]) {
      expect(validateSchedule({ ...DEFAULT_SCHEDULE, ...bad }).ok).toBe(false)
    }
    expect(validateSchedule(null).ok).toBe(false)
  })
})

describe('dailyWindow', () => {
  const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m, 0, 0)
  test('no hours: always open', () => {
    expect(dailyWindow({ dailyFrom: '', dailyTo: '' }, at(3))).toEqual({ open: true, closesAt: null, opensAt: null })
  })
  test('a day window', () => {
    const w = { dailyFrom: '09:00', dailyTo: '18:00' }
    expect(dailyWindow(w, at(10))).toEqual({ open: true, closesAt: at(18).getTime(), opensAt: null })
    expect(dailyWindow(w, at(7))).toEqual({ open: false, closesAt: null, opensAt: at(9).getTime() })
    expect(dailyWindow(w, at(19)).opensAt).toBe(new Date(2026, 0, 6, 9).getTime())
  })
  test('a night window across midnight', () => {
    const w = { dailyFrom: '22:00', dailyTo: '07:00' }
    expect(dailyWindow(w, at(23))).toEqual({ open: true, closesAt: new Date(2026, 0, 6, 7).getTime(), opensAt: null })
    expect(dailyWindow(w, at(3))).toEqual({ open: true, closesAt: at(7).getTime(), opensAt: null })
    expect(dailyWindow(w, at(12))).toMatchObject({ open: false, opensAt: at(22).getTime() })
  })
})

describe('the rest and the estimate', () => {
  test('the rest doubles after each bad run, up to ×8', () => {
    expect([0, 1, 2, 3, 4, 9].map((n) => restAfter(30, n))).toEqual([30, 60, 120, 240, 240, 240])
  })
  test('400 orders in 2 hours with a 30-minute rest', () => {
    const e = estimateSchedule({ perRun: 400, maxRunMinutes: 120, restMinutes: 30 }, 20000)
    expect(e.perRunReal).toBe(400) // 400 × 12 s = 80 min < 120
    expect(e.runMinutes).toBe(Math.ceil((400 * SECONDS_PER_ORDER) / 60))
    expect(e.runs).toBe(50)
    expect(e.perDay).toBeGreaterThan(4000)
    expect(e.totalHours).toBeGreaterThan(50)
  })
  test('the time cap bounds a run', () => {
    expect(estimateSchedule({ perRun: 2000, maxRunMinutes: 60, restMinutes: 30 }, 1000).perRunReal).toBe(300)
    expect(estimateSchedule({ perRun: 400, maxRunMinutes: 120, restMinutes: 30 }, 0)).toMatchObject({ runs: 0, totalHours: 0 })
  })
})

describe('scheduleBrief: what the bot is told', () => {
  const st = { ...IDLE_SCHEDULE_STATE, phase: 'blocked' as const, note: 'x'.repeat(500), pending: 40, okTotal: 12, runs: 3, badRuns: 3, nextRunAt: 99 }
  test('a switched-off schedule is just «off»', () => {
    expect(scheduleBrief({ enabled: false }, st)).toEqual({ phase: 'off', note: '', pending: 40, okTotal: 12, runs: 3, badRuns: 3, nextRunAt: 0 })
  })
  test('a running one passes its phase, counters and a short note', () => {
    const b = scheduleBrief({ enabled: true }, st)
    expect(b).toMatchObject({ phase: 'blocked', pending: 40, okTotal: 12, runs: 3, badRuns: 3, nextRunAt: 99 })
    expect(b.note.length).toBe(200)
  })
})
