import { guard } from '@/server/middleware'
import { jsonFail, jsonOk } from '@/server/envelope'
import { estimateSchedule, validateSchedule } from '@/core/orders-schedule'
import { saveScheduleConfig, schedule, scheduleConfig } from '@/lib/public-orders/download-schedule-real'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * «Avtomatik yuklash jadvali» (lib/public-orders/download-schedule): the order files downloaded in RUNS with rests between them, by itself, while the app is open.
 *
 *   GET   → { config, state, estimate }
 *   POST  { action: 'save', config } | { action: 'now' } (end the rest, start the next run) | { action: 'reset' } (after a block)
 *
 * Opt-in: nothing runs until `config.enabled` is saved from Settings-like card in Qarorlar. Switching it on is a click; the timer itself is started by
 * `instrumentation.ts` and does nothing while it is off. Each run is the normal download job (same captcha, same gates, same pace).
 */
const view = async () => {
  const sch = schedule()
  await sch.ready()
  const config = scheduleConfig()
  const state = sch.state()
  return { config, state, estimate: estimateSchedule(config, state.pending ?? 0) }
}

export const GET = guard(async () => jsonOk(await view()), { rateLimit: false })

export const POST = guard(
  async (req) => {
    let body: { action?: unknown; config?: unknown } | null = null
    try {
      body = await req.json()
    } catch {
      /* falls through */
    }
    const sch = schedule()
    await sch.ready()
    if (body?.action === 'save') {
      const v = validateSchedule(body.config)
      if (!v.ok) return jsonFail(v.error, 'bad_request', 400)
      await saveScheduleConfig(v.value)
      return jsonOk(await view())
    }
    if (body?.action === 'now') {
      await sch.runNow()
      await sch.tick()
      return jsonOk(await view())
    }
    if (body?.action === 'reset') {
      await sch.reset()
      await sch.tick()
      return jsonOk(await view())
    }
    return jsonFail("action 'save' (config bilan), 'now' yoki 'reset' kerak", 'bad_request', 400)
  },
  { maxBodyBytes: 8 * 1024 },
)
