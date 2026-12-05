/** The timed download: runs with rests between them (fake clock, fake download job, no network). */
import { describe, expect, test } from 'bun:test'
import { DEFAULT_SCHEDULE, MAX_BAD_RUNS, RETRY_AFTER_HOURS, TIME_UP_NOTE, type ScheduleConfig, type ScheduleState } from '@/core/orders-schedule'
import { createSchedule, type ScheduleJob } from '../download-schedule'
import type { JobState } from '../download-job'

const MIN = 60_000
const idOf = (n: number): string => `11111111-0000-4000-8000-${String(n).padStart(12, '0')}`
const jobState = (over: Partial<JobState> = {}): JobState => ({ phase: 'done', total: 0, done: 0, ok: 0, removed: 0, deferred: 0, problems: [], current: '', note: '', resumeAt: 0, startedAt: 0, finishedAt: 0, log: [], activeAt: 0, ...over })

function rig(cfg: Partial<ScheduleConfig> = {}, total = 1000) {
  let t = Date.UTC(2026, 0, 5, 12, 0, 0) // a Monday noon, UTC; tests that use the daily hours pass `date`
  const config: ScheduleConfig = { ...DEFAULT_SCHEDULE, enabled: true, resumeOnLaunch: true, perRun: 5, maxRunMinutes: 60, restMinutes: 30, ...cfg }
  const started: Array<{ ids: string[]; until: number }> = []
  const box = { running: false, st: jobState(), next: 0, total, saved: null as { state: ScheduleState; failed: Record<string, number> } | null }
  const job: ScheduleJob = {
    isRunning: () => box.running,
    state: () => box.st,
    start: (ids, o) => {
      started.push({ ids, until: o.until })
      box.running = true
      box.st = jobState({ phase: 'running', total: ids.length })
      return { ok: true }
    },
    stop: () => void (box.running = false),
  }
  const s = createSchedule({
    config: () => config,
    job,
    pick: async (_c, n, skip) => {
      const ids: string[] = []
      for (let i = box.next; i < box.total && ids.length < n; i++) if (!skip.has(idOf(i))) ids.push(idOf(i))
      return { ids, total: box.total - box.next }
    },
    save: (state, failed) => void (box.saved = { state, failed }),
    load: async () => null,
    now: () => t,
    date: (x) => new Date(x),
  })
  /** the run ends (as the real job would) */
  const endRun = (over: Partial<JobState>) => {
    box.running = false
    box.st = jobState({ phase: 'done', ...over })
    box.next += over.ok ?? 0
  }
  const at = (ms: number) => void (t += ms)
  return { s, config, started, box, endRun, at, now: () => t }
}

describe('the schedule', () => {
  test('does nothing at all while it is off', async () => {
    const r = rig({ enabled: false })
    await r.s.tick()
    expect(r.started).toHaveLength(0)
    expect(r.s.state().phase).toBe('off')
  })

  test('a run takes the next orders with a deadline, rests, and then runs again', async () => {
    const r = rig()
    await r.s.tick()
    expect(r.started).toHaveLength(1)
    expect(r.started[0]!.ids).toEqual([0, 1, 2, 3, 4].map(idOf))
    expect(r.started[0]!.until).toBe(r.now() + 60 * MIN)
    expect(r.s.state().phase).toBe('running')
    await r.s.tick()
    expect(r.started).toHaveLength(1) // one run at a time
    r.endRun({ ok: 5, done: 5, total: 5 })
    r.at(20 * MIN)
    await r.s.tick()
    expect(r.s.state()).toMatchObject({ phase: 'resting', runs: 1, okTotal: 5, badRuns: 0 })
    r.at(29 * MIN)
    await r.s.tick()
    expect(r.started).toHaveLength(1) // still resting
    r.at(2 * MIN)
    await r.s.tick()
    expect(r.started).toHaveLength(2)
    expect(r.started[1]!.ids[0]).toBe(idOf(5)) // the next orders, not the same ones
  })

  test('a run that hit its time is not a bad run', async () => {
    const r = rig()
    await r.s.tick()
    r.endRun({ phase: 'stopped', ok: 3, done: 3, total: 5, note: `${TIME_UP_NOTE}: 2 ta qaror keyingi yurishga qoldi` })
    await r.s.tick()
    expect(r.s.state()).toMatchObject({ phase: 'resting', badRuns: 0, last: { ok: 3, bad: false } })
  })

  test('a run the site refused doubles the rest; three in a row stop the schedule until reset', async () => {
    const r = rig()
    for (let i = 1; i <= MAX_BAD_RUNS; i++) {
      await r.s.tick()
      expect(r.started).toHaveLength(i)
      r.endRun({ phase: 'done', ok: 0, done: 3, total: 5, deferred: 2, problems: [{ pdfId: idOf(i), caseNumber: '', instance: '', kind: 'manual', message: 'x' }] })
      await r.s.tick()
      if (i < MAX_BAD_RUNS) {
        expect(r.s.state().phase).toBe('resting')
        expect(r.s.state().restUntil - r.now()).toBe(30 * MIN * 2 ** i) // 60, 120 minutes
        r.at(30 * MIN * 2 ** i + MIN)
      }
    }
    expect(r.s.state().phase).toBe('blocked')
    r.at(24 * 60 * MIN)
    await r.s.tick()
    expect(r.started).toHaveLength(MAX_BAD_RUNS) // a blocked schedule stays blocked
    await r.s.reset()
    await r.s.tick()
    expect(r.started).toHaveLength(MAX_BAD_RUNS + 1)
  })

  test('orders that failed are left out of the next runs, and tried again after the retry time', async () => {
    const r = rig()
    await r.s.tick()
    r.endRun({ phase: 'done', ok: 4, done: 5, total: 5, problems: [{ pdfId: idOf(2), caseNumber: '', instance: '', kind: 'other', message: 'x' }] })
    r.box.next = 0 // the fake list does not shrink by itself: order 2 would be picked again if it were not skipped
    await r.s.tick()
    r.at(31 * MIN)
    await r.s.tick()
    expect(r.started[1]!.ids).not.toContain(idOf(2))
    expect(r.s.state().skipped).toBe(1)
    r.endRun({ ok: 5, done: 5, total: 5 })
    await r.s.tick()
    r.box.next = 0 // (the fake list again starts at the front)
    r.at((RETRY_AFTER_HOURS + 1) * 60 * MIN)
    await r.s.tick()
    expect(r.started[2]!.ids).toContain(idOf(2))
  })

  test('orders the site has no file for are only data: a run made of them is not a bad run and they are not remembered as failures', async () => {
    const r = rig()
    await r.s.tick()
    const gone = [1, 2, 3].map((n) => ({ pdfId: idOf(n), caseNumber: '', instance: '', kind: 'missing' as const, message: 'x' }))
    r.endRun({ phase: 'done', ok: 0, done: 3, total: 5, removed: 3, problems: gone })
    await r.s.tick()
    expect(r.s.state()).toMatchObject({ phase: 'resting', badRuns: 0, last: { bad: false, problems: 0 } })
    expect(Object.keys(r.box.saved!.failed)).toEqual([])
  })

  test('a manual download is never interrupted: the schedule waits for it', async () => {
    const r = rig()
    r.box.running = true // a person pressed «Barchasini yuklash»
    await r.s.tick()
    expect(r.started).toHaveLength(0)
    expect(r.s.state().phase).toBe('waiting')
    r.box.running = false
    await r.s.tick()
    expect(r.started).toHaveLength(1)
  })

  test('finished when nothing is left; looked at again later', async () => {
    const r = rig({}, 0)
    await r.s.tick()
    expect(r.s.state().phase).toBe('finished')
    r.box.total = 7
    r.at(2 * MIN)
    await r.s.tick()
    expect(r.started).toHaveLength(0) // not looked at yet
    r.at(10 * MIN)
    await r.s.tick()
    expect(r.started).toHaveLength(1)
  })

  test('switching it off during a run stops the job after the order in flight', async () => {
    const r = rig()
    await r.s.tick()
    r.config.enabled = false
    await r.s.tick()
    expect(r.box.running).toBe(false)
    expect(r.s.state().phase).toBe('off')
  })

  test('daily hours: no run outside them, and a run is cut where they end', async () => {
    // local time is whatever this machine uses: build the hours around the fake clock's own local time
    const base = rig()
    const d = new Date(base.now())
    const hh = (x: number) => `${String(Math.floor((((x % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:${String((((x % 1440) + 1440) % 1440) % 60).padStart(2, '0')}`
    const cur = d.getHours() * 60 + d.getMinutes()
    const outside = rig({ dailyFrom: hh(cur + 120), dailyTo: hh(cur + 240) })
    await outside.s.tick()
    expect(outside.started).toHaveLength(0)
    expect(outside.s.state().phase).toBe('waiting')
    const inside = rig({ dailyFrom: hh(cur - 60), dailyTo: hh(cur + 30), maxRunMinutes: 120 })
    await inside.s.tick()
    expect(inside.started).toHaveLength(1)
    expect(inside.started[0]!.until).toBe(inside.now() + 30 * MIN) // the window closes before the run's own limit
  })

  test('a restart keeps the rest and the counters; a run cannot have survived it', async () => {
    const saved: ScheduleState = { phase: 'running', note: '', runStartedAt: 5, runUntil: 9, restUntil: 0, nextRunAt: 0, runs: 3, okTotal: 120, badRuns: 1, last: null, pending: 40, skipped: 0 }
    const cfg: ScheduleConfig = { ...DEFAULT_SCHEDULE, enabled: true, resumeOnLaunch: true, perRun: 2 }
    const started: string[][] = []
    const s = createSchedule({
      config: () => cfg,
      job: { isRunning: () => false, state: () => jobState(), start: (ids) => (started.push(ids), { ok: true }), stop: () => {} },
      pick: async () => ({ ids: [idOf(1)], total: 1 }),
      save: () => {},
      load: async () => ({ state: saved, failed: {} }),
      now: () => 1_000_000,
    })
    await s.ready()
    expect(s.state()).toMatchObject({ phase: 'waiting', runs: 3, okTotal: 120, badRuns: 1 })
    await s.tick()
    expect(started).toHaveLength(1)
  })
})

describe('opening the app never starts downloads by itself', () => {
  test('a schedule that was left switched on does not begin a run after a start until a click releases it', async () => {
    const r = rig({ resumeOnLaunch: false })
    await r.s.tick()
    await r.s.tick()
    expect(r.started).toHaveLength(0)
    expect(r.s.state().phase).toBe('waiting')
    expect(r.s.state().note).toContain('Ilova yangi ochildi')
    expect(r.s.active()).toBe(false) // it does not keep the app alive while it waits for a click
    await r.s.runNow() // «Hozir boshlash»
    await r.s.tick()
    expect(r.started).toHaveLength(1)
    // …and the next runs after the rest need no click
    r.endRun({ ok: 5 })
    await r.s.tick()
    r.at(31 * MIN)
    await r.s.tick()
    expect(r.started).toHaveLength(2)
  })
  test('saving the settings (switching it on) is a click: it releases the hold', async () => {
    const r = rig({ resumeOnLaunch: false })
    await r.s.tick()
    expect(r.started).toHaveLength(0)
    r.s.release()
    await r.s.tick()
    expect(r.started).toHaveLength(1)
  })
  test('with «continue on launch» ticked, a schedule left on goes on at once, as before', async () => {
    const r = rig({ resumeOnLaunch: true })
    await r.s.tick()
    expect(r.started).toHaveLength(1)
  })
})

describe('the captcha readers\' quota and the schedule', () => {
  test('a run stopped by the quota is WAITING, not a failed run: it rests until the quota is back (no doubled rest, no «blocked»), then runs again', async () => {
    const r = rig()
    await r.s.tick()
    const back = r.now() + 4 * 60 * MIN
    r.endRun({ ok: 0, deferred: 5, note: 'VLM kvotasi tugagan: 13:00 da tiklanadi', resumeAt: back })
    await r.s.tick()
    expect(r.s.state()).toMatchObject({ phase: 'resting', restUntil: back, badRuns: 0, runs: 1 })
    expect(r.s.state().note).toContain('VLM kvotasi tugagan')
    // the same again, three times: still never «blocked» (a daily quota is not a broken site)
    for (let k = 0; k < 3; k++) {
      r.at(4 * 60 * MIN + 1)
      await r.s.tick()
      const again = r.now() + 4 * 60 * MIN
      r.endRun({ ok: 0, deferred: 5, note: 'VLM kvotasi tugagan', resumeAt: again })
      await r.s.tick()
      expect(r.s.state().phase).toBe('resting')
    }
    expect(r.s.state().badRuns).toBe(0)
    r.at(4 * 60 * MIN + 1)
    await r.s.tick()
    expect(r.started.length).toBeGreaterThanOrEqual(5) // it went on by itself once the time came
  })
})

