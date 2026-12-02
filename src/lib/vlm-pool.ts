import type { VlmFailure, VlmInput } from '@/core/vlm'
import { keyHint, vlmId, vlmKind } from '@/core/vlm'
import { VlmError, type VisionRequest } from './vlm-client'

/**
 * Several captcha readers taken IN TURN (round robin), with failover. Every question starts at the provider after the
 * one that answered last, so the free quotas are used evenly; if that provider fails, the next one is asked at once,
 * before anything is retried. A provider that says «limit reached» (or whose key / model is wrong) is skipped for a
 * while instead of being asked again on every picture. When all of them fail the error lists each reason.
 * Pure: the providers, the call and the clock are injected (server wiring: lib/billing.ts).
 */

/** how long a provider is left alone after a failure of this kind (0 = ask again at once) */
export const COOLDOWN_MS: Record<VlmFailure, number> = {
  rate_limited: 5 * 60_000, // out of quota: minutes, not seconds
  bad_key: 30 * 60_000, // the operator has to fix it; do not hammer
  bad_model: 30 * 60_000,
  not_vision: 30 * 60_000,
  http_error: 30_000,
  network: 30_000,
  timeout: 30_000,
  empty: 0,
}

export class VlmPoolError extends Error {
  constructor(message: string, public failures: { id: string; kind: VlmFailure | 'other'; message: string; /** when this reader's quota is back (epoch ms), when its answer said so */ until?: number }[]) {
    super(message)
  }
}

export interface VlmPoolDeps {
  list: () => VlmInput[]
  call: (cfg: VlmInput, req: VisionRequest) => Promise<string>
  now: () => number
  log: (line: string) => void
}

export interface VlmAnswer {
  text: string
  /** «gemini · gemini-3.5-flash-lite» */
  via: string
}

/** «gemini»; when one provider is saved with several keys, «gemini ••••9999» tells them apart */
const nameIn = (all: VlmInput[], v: VlmInput): string =>
  all.filter((x) => vlmKind(x) === vlmKind(v)).length > 1 ? `${vlmKind(v)} ${keyHint(v.apiKey)}` : vlmKind(v)
const label = (all: VlmInput[], v: VlmInput): string => `${nameIn(all, v)} · ${v.model}`

export function createVlmPool(deps: VlmPoolDeps) {
  let next = 0 // the id-less position to start from: «after the one that answered last»
  const resting = new Map<string, number>() // id → not before
  /** readers whose 429 NAMED the time the quota is back (the daily quota: Pacific midnight): nothing is asked of them before it, not even when every reader is resting */
  const frozen = new Map<string, { until: number; name: string; message: string }>()

  return {
    async ask(req: VisionRequest): Promise<VlmAnswer> {
      const all = deps.list()
      if (!all.length) throw new VlmPoolError('VLM sozlanmagan', [])
      const start = next % all.length
      const turn = [...all.slice(start), ...all.slice(0, start)]
      const now = deps.now()
      const open = turn.filter((v) => (frozen.get(vlmId(v))?.until ?? 0) <= now)
      if (!open.length) {
        // every reader is out of its daily quota: asking would only be refused again. Say so, with the time it is back
        throw new VlmPoolError(
          `barcha VLM kvotasi tugagan: ${turn.map((v) => nameIn(all, v)).join(', ')}`,
          turn.map((v) => ({ id: nameIn(all, v), kind: 'rate_limited' as const, message: frozen.get(vlmId(v))?.message ?? '', until: frozen.get(vlmId(v))?.until })),
        )
      }
      const awake = open.filter((v) => (resting.get(vlmId(v)) ?? 0) <= now)
      const order = awake.length ? awake : open // everyone resting: ask anyway, better than giving up
      const failures: VlmPoolError['failures'] = []
      for (const v of order) {
        const id = vlmId(v)
        try {
          const text = await deps.call(v, req)
          resting.delete(id)
          frozen.delete(id)
          next = all.findIndex((x) => vlmId(x) === id) + 1
          return { text, via: label(all, v) }
        } catch (e) {
          const kind: VlmFailure | 'other' = e instanceof VlmError ? e.kind : 'other'
          const msg = e instanceof Error ? e.message : String(e)
          const until = e instanceof VlmError && kind === 'rate_limited' ? e.restUntil : undefined
          failures.push({ id: nameIn(all, v), kind, message: msg, ...(until ? { until } : {}) })
          if (kind !== 'other') resting.set(id, until ?? deps.now() + COOLDOWN_MS[kind])
          if (until && e instanceof VlmError && e.daily) frozen.set(id, { until, name: nameIn(all, v), message: msg })
          const more = order.indexOf(v) < order.length - 1
          deps.log(`[captcha] VLM ${label(all, v)} failed (${kind}: ${msg.slice(0, 120)})${more ? ' → trying the next provider' : ''}`)
        }
      }
      next = (start + 1) % all.length // do not start on the same failing one next time
      throw new VlmPoolError(`barcha VLM xato berdi: ${failures.map((f) => `${f.id} (${f.kind})`).join(', ')}`, failures)
    },
    /**
     * When the readers' DAILY quota is back, if every saved reader is out of it (the earliest time any of them is back); null when at least one can be asked (or none is saved).
     * The download job waits for this time instead of burning orders on a quota that cannot answer.
     */
    backAt(): number | null {
      const all = deps.list()
      if (!all.length) return null
      const now = deps.now()
      const times: number[] = []
      for (const v of all) {
        const f = frozen.get(vlmId(v))
        if (!f || f.until <= now) return null
        times.push(f.until)
      }
      return Math.min(...times)
    },
    /** for the Settings status and tests */
    restingUntil: (id: string): number => resting.get(id) ?? 0,
    reset(): void {
      next = 0
      resting.clear()
      frozen.clear()
    },
  }
}
