import { dailyWindow, IDLE_SCHEDULE_STATE, MAX_BAD_RUNS, restAfter, RETRY_AFTER_HOURS, TIME_UP_NOTE, type ScheduleConfig, type ScheduleState } from '@/core/orders-schedule'
import type { JobState } from './download-job'

/**
 * The timer of «Avtomatik yuklash jadvali»: it runs the download job in RUNS with rests between them (the rules and the reasons: `core/orders-schedule`).
 * One `tick()` every half minute decides what to do; it does nothing at all while the schedule is off. Pure orchestration over injected functions, tested with a
 * fake clock and a fake job; the real one is `download-schedule-real`.
 *
 *   off → (switched on) → [outside the daily hours: waiting] → RUNNING (the download job with the next `perRun` orders and a deadline) → RESTING → RUNNING …
 *   → FINISHED when no order is left (looked at again every 10 minutes: a filter search may bring new ones) or BLOCKED after `MAX_BAD_RUNS` bad runs in a row.
 *
 * A manual «Barchasini yuklash» is never interrupted: while one runs the schedule waits. Orders that failed in a run are left out for `RETRY_AFTER_HOURS`, so a few
 * orders the site will not give do not take the front of the list in every run.
 */

export interface ScheduleJob {
  isRunning: () => boolean
  state: () => JobState
  start: (ids: string[], opts: { until: number }) => { ok: true } | { ok: false; error: string }
  stop: () => void
}

export interface ScheduleDeps {
  config: () => ScheduleConfig
  job: ScheduleJob
  /** the next `n` not-yet-downloaded orders (never the ones in `skip`) and how many are left in all */
  pick: (cfg: ScheduleConfig, n: number, skip: ReadonlySet<string>) => Promise<{ ids: string[]; total: number }>
  /** persist (state + the failed list) */
  save: (state: ScheduleState, failed: Record<string, number>) => void | Promise<void>
  load: () => Promise<{ state: ScheduleState; failed: Record<string, number> } | null>
  now?: () => number
  /** a local-time clock for the daily hours (tests pass a fixed date) */
  date?: (t: number) => Date
}

const MIN = 60_000
const RECHECK_FINISHED_MS = 10 * MIN
const MAX_FAILED = 5000

export function createSchedule(deps: ScheduleDeps) {
  const now = deps.now ?? Date.now
  const dateOf = deps.date ?? ((t: number) => new Date(t))
  let st: ScheduleState = { ...IDLE_SCHEDULE_STATE }
  let failed: Record<string, number> = {}
  let ownRun = false
  let ticking = false
  let lastCheck = 0
  /** the app was just started: with `resumeOnLaunch` off, no run begins until a click releases it (opening the app never starts downloads by itself) */
  let hold = true

  const ready: Promise<void> = deps
    .load()
    .then((r) => {
      if (!r) return
      st = { ...IDLE_SCHEDULE_STATE, ...r.state }
      failed = r.failed
      // a run cannot have survived a restart (the job lives in memory)
      if (st.phase === 'running') st.phase = 'waiting'
    })
    .catch(() => {})

  const persist = async (): Promise<void> => {
    const keys = Object.keys(failed)
    if (keys.length > MAX_FAILED) for (const k of keys.sort((a, b) => failed[a]! - failed[b]!).slice(0, keys.length - MAX_FAILED)) delete failed[k]
    await deps.save(st, failed)
  }
  const skipSet = (t: number): Set<string> => new Set(Object.entries(failed).filter(([, at]) => t - at < RETRY_AFTER_HOURS * 60 * MIN).map(([id]) => id))

  /** our run has ended: what came of it, and the rest that follows */
  function finishRun(cfg: ScheduleConfig, t: number): void {
    ownRun = false
    const js = deps.job.state()
    const timeUp = js.note.startsWith(TIME_UP_NOTE)
    // the captcha readers' daily quota is used up and the job said when it is back: that is waiting, not a failed run (no doubled rest, no «blocked»)
    const quota = js.resumeAt > t
    // an order the site has no file for (`missing`, `removed`) is only data: it is neither a failure of the run nor retried (the download job already set it aside)
    const real = js.problems.filter((p) => p.kind !== 'missing' && p.kind !== 'removed')
    const attempted = real.length + js.ok
    const bad = !timeUp && !quota && (js.deferred > 0 || (attempted > 0 && js.ok === 0) || (!!js.note && js.phase !== 'done'))
    for (const p of real) failed[p.pdfId.toLowerCase()] = t
    st.runs++
    st.okTotal += js.ok
    st.badRuns = bad ? st.badRuns + 1 : 0
    st.last = { at: t, minutes: Math.max(0, Math.round((t - st.runStartedAt) / MIN)), ok: js.ok, problems: real.length, bad, note: js.note.slice(0, 240) }
    st.runStartedAt = 0
    st.runUntil = 0
    if (quota) {
      st.restUntil = js.resumeAt
      st.nextRunAt = js.resumeAt
      st.phase = 'resting'
      st.note = `VLM kvotasi tugagan: ${new Date(js.resumeAt).toLocaleTimeString('uz', { hour: '2-digit', minute: '2-digit' })} da oʻzi davom etadi`
      return
    }
    if (st.badRuns >= MAX_BAD_RUNS) {
      st.phase = 'blocked'
      st.note = `${MAX_BAD_RUNS} yurish ketma-ket muvaffaqiyatsiz tugadi${js.note ? `: ${js.note.slice(0, 240)}` : ''}. Captcha va sayt holatini tekshiring, soʻng «Qayta boshlash» ni bosing.`
      st.restUntil = 0
      st.nextRunAt = 0
      return
    }
    const rest = restAfter(cfg.restMinutes, st.badRuns)
    st.restUntil = t + rest * MIN
    st.nextRunAt = st.restUntil
    st.phase = 'resting'
    st.note = bad ? `Yurish muammo bilan tugadi: dam olish ${rest} daqiqa (odatdagidan uzoqroq)` : `Dam olish ${rest} daqiqa`
  }

  async function tick(): Promise<void> {
    if (ticking) return
    ticking = true
    try {
      await ready
      const cfg = deps.config()
      const t = now()
      if (ownRun && !deps.job.isRunning()) finishRun(cfg, t)
      if (!cfg.enabled) {
        if (ownRun && deps.job.isRunning()) deps.job.stop() // switched off during a run: it ends after the order in flight
        if (st.phase !== 'off') {
          st.phase = 'off'
          st.note = ''
          st.nextRunAt = 0
          await persist()
        }
        return
      }
      if (st.phase === 'off') st.phase = 'waiting' // switched on
      if (st.phase === 'blocked') return
      if (ownRun) {
        const js = deps.job.state()
        st.phase = 'running'
        st.note = `Yurish davom etmoqda: ${js.done}/${js.total}`
        return
      }
      if (deps.job.isRunning()) {
        st.phase = 'waiting'
        st.note = 'Qoʻlda yuklash ketmoqda: tugagach jadval davom etadi'
        return
      }
      if (hold && !cfg.resumeOnLaunch) {
        st.phase = 'waiting'
        st.nextRunAt = 0
        st.note = 'Ilova yangi ochildi: jadval yoqilgan, lekin oʻzi boshlamaydi. «Hozir boshlash» ni bosing (yoki «Ilova ochilganda ham davom etsin» ni belgilang)'
        return
      }
      if (t < st.restUntil) {
        st.phase = 'resting'
        const w = dailyWindow(cfg, dateOf(st.restUntil))
        st.nextRunAt = w.open ? st.restUntil : (w.opensAt ?? st.restUntil)
        return
      }
      if (st.phase === 'finished' && t - lastCheck < RECHECK_FINISHED_MS) return
      const w = dailyWindow(cfg, dateOf(t))
      if (!w.open) {
        st.phase = 'waiting'
        st.nextRunAt = w.opensAt ?? 0
        st.note = `Kunlik soatlar ${cfg.dailyFrom}–${cfg.dailyTo}: keyingi yurish ${new Date(w.opensAt ?? t).toLocaleTimeString('uz', { hour: '2-digit', minute: '2-digit' })} da`
        return
      }
      lastCheck = t
      const skip = skipSet(t)
      const { ids, total } = await deps.pick(cfg, cfg.perRun, skip)
      st.pending = total + skip.size > 0 ? total : 0
      st.skipped = skip.size
      if (!ids.length) {
        st.phase = 'finished'
        st.nextRunAt = 0
        st.note = skip.size ? `Yuklanadigan qaror qolmadi (${skip.size} tasi yaqinda muvaffaqiyatsiz boʻlgani uchun ${RETRY_AFTER_HOURS} soatdan keyin qayta uriniladi)` : 'Yuklanadigan qaror qolmadi'
        await persist()
        return
      }
      const until = Math.min(t + cfg.maxRunMinutes * MIN, w.closesAt ?? Infinity)
      const r = deps.job.start(ids, { until })
      if (!r.ok) {
        st.phase = 'waiting'
        st.note = r.error
        return
      }
      ownRun = true
      st.phase = 'running'
      st.runStartedAt = t
      st.runUntil = until
      st.restUntil = 0
      st.nextRunAt = 0
      st.note = `Yurish boshlandi: ${ids.length} ta qaror`
      await persist()
    } finally {
      ticking = false
    }
  }

  return {
    ready: (): Promise<void> => ready,
    tick,
    state: (): ScheduleState => ({ ...st, last: st.last ? { ...st.last } : null }),
    /** is the schedule keeping the app busy (on, and not finished or blocked)? */
    active: (): boolean => st.phase === 'running' || st.phase === 'resting' || (st.phase === 'waiting' && deps.config().enabled && !(hold && !deps.config().resumeOnLaunch)),
    /** a click (starting it, saving its settings) releases the launch hold */
    release: (): void => void (hold = false),
    /** end the rest: the next run may start at the next tick */
    async runNow(): Promise<void> {
      hold = false
      if (st.phase === 'resting' || st.phase === 'waiting' || st.phase === 'finished') {
        st.restUntil = 0
        lastCheck = 0
        if (st.phase === 'finished') st.phase = 'waiting'
        await persist()
      }
    },
    /** after a block: forget the bad runs and the failed list, and start again */
    async reset(): Promise<void> {
      if (ownRun) return
      hold = false // a click
      st.badRuns = 0
      st.restUntil = 0
      st.phase = deps.config().enabled ? 'waiting' : 'off'
      st.note = ''
      failed = {}
      st.skipped = 0
      lastCheck = 0
      await persist()
    },
  }
}
