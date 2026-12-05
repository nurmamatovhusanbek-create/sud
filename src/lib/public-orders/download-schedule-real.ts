import 'server-only'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SCHEDULE, IDLE_SCHEDULE_STATE, validateSchedule, type ScheduleConfig, type ScheduleState } from '@/core/orders-schedule'
import { searchLibrary } from '@/core/public-orders'
import { createSchedule } from './download-schedule'
import { downloadJob } from './download-job-real'
import { dataDir } from './data-dir'
import { readHidden } from './hidden-store'
import { listPdfs, syncDownloads } from './pdf-store'
import { allOrders } from './store'
import { libraryNative } from './library-index'

/**
 * The real schedule: its settings and counters in `download-schedule.json` next to the order store (0600, written through a temp file), a timer that ticks every
 * 30 s and does nothing while the schedule is off, started by `instrumentation.ts`. Held on `globalThis` (a route bundle and the instrumentation hook are bundled
 * separately and must see the same one).
 */
type Sched = ReturnType<typeof createSchedule>
interface Slot {
  sched?: Sched
  config?: ScheduleConfig
  timer?: ReturnType<typeof setInterval>
}
const g = globalThis as unknown as { __sudDownloadSchedule?: Slot }
const slot = (): Slot => (g.__sudDownloadSchedule ??= {})

const file = (): string => path.join(dataDir(), 'download-schedule.json')

function readFile(): { config: ScheduleConfig; state: ScheduleState | null; failed: Record<string, number> } {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8')) as { config?: unknown; state?: Partial<ScheduleState>; failed?: Record<string, number> }
    const v = validateSchedule(j.config)
    return { config: v.ok ? v.value : DEFAULT_SCHEDULE, state: j.state ? { ...IDLE_SCHEDULE_STATE, ...j.state } : null, failed: j.failed && typeof j.failed === 'object' ? j.failed : {} }
  } catch {
    return { config: DEFAULT_SCHEDULE, state: null, failed: {} }
  }
}

function writeFile(config: ScheduleConfig, state: ScheduleState, failed: Record<string, number>): void {
  fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 })
  const tmp = `${file()}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ config, state, failed }), { mode: 0o600 })
  fs.renameSync(tmp, file()) // never a half-written file
}

export const scheduleConfig = (): ScheduleConfig => (slot().config ??= readFile().config)

export function schedule(): Sched {
  const s = slot()
  return (s.sched ??= createSchedule({
    config: scheduleConfig,
    job: downloadJob(),
    pick: async (cfg, n, skip) => {
      const q = { q: '', status: 'never' as const, courtType: cfg.courtType, instance: cfg.instance }
      const lim = { offset: 0, limit: n + skip.size }
      // the index answers (the same filters as the Qarorlar page: «Yuklanmagan», cleared ones left out); the plain way is the fallback
      const r =
        (await libraryNative({ ...q, ...lim }).catch(() => null)) ??
        (await (async () => {
          const [orders, saved, hidden] = await Promise.all([allOrders(), listPdfs(), readHidden()])
          const history = await syncDownloads(saved)
          return searchLibrary(orders, saved, history, { ...q, hidden, ...lim })
        })())
      const ids = r.items.filter((o) => o.pdfId && !skip.has(o.pdfId.toLowerCase())).map((o) => o.pdfId).slice(0, n)
      return { ids, total: Math.max(0, r.total - skip.size) }
    },
    save: (state, failed) => writeFile(scheduleConfig(), state, failed),
    load: async () => {
      const r = readFile()
      return r.state ? { state: r.state, failed: r.failed } : null
    },
  }))
}

/** change the settings (already validated) and keep them on disk */
export async function saveScheduleConfig(config: ScheduleConfig): Promise<void> {
  slot().config = config
  const sch = schedule()
  sch.release() // saving the settings is a click: switching it on starts it
  writeFile(config, sch.state(), readFile().failed)
  await sch.tick() // switching on / off takes effect now, not after the next tick
}

const TICK_MS = 30_000

/** Start the timer once. It reads nothing and sends nothing while the schedule is off. */
export function startDownloadSchedule(): void {
  const s = slot()
  if (s.timer) return
  s.timer = setInterval(() => void schedule().tick().catch((e) => console.error('[orders-schedule]', e instanceof Error ? e.message : e)), TICK_MS)
  s.timer.unref?.()
  void schedule().tick().catch(() => {})
}

export const downloadScheduleActive = (): boolean => !!g.__sudDownloadSchedule?.sched?.active()
