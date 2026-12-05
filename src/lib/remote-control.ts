import 'server-only'
import { scheduleBrief } from '@/core/orders-schedule'
import type { PartiesJobState } from '@/core/order-parties'

/**
 * REMOTE CONTROL from the bot: the admin (and only he, proved on the bot's side by his Telegram id AND a fingerprint / face / password) can start, pause and recheck the long jobs from his
 * phone when the app has stopped on the computer. The app does it ONLY when its owner switched «Masofaviy boshqaruv» on (Settings › Telegram › Bot bilan ulanish; off by default), and it
 * does exactly what the same button does here: nothing new can be started that a person at the computer could not start.
 */

export type RemoteKind = 'downloads_run' | 'downloads_stop' | 'parties_start' | 'parties_stop' | 'parties_recheck'
export const REMOTE_KINDS: readonly RemoteKind[] = ['downloads_run', 'downloads_stop', 'parties_start', 'parties_stop', 'parties_recheck']
export type RemoteScope = 'downloaded' | 'all' | 'recheck'
export interface RemoteCommand {
  kind: RemoteKind
  scope?: RemoteScope
}

/** the command in the bot's answer, checked: a known kind, a known scope; anything else is dropped */
export function parseCommand(kind: unknown, scope: unknown): RemoteCommand | null {
  if (typeof kind !== 'string' || !(REMOTE_KINDS as readonly string[]).includes(kind)) return null
  const s = scope === 'downloaded' || scope === 'all' || scope === 'recheck' ? scope : undefined
  return { kind: kind as RemoteKind, scope: s }
}

/** what a command needs from the app (injected: the real ones are below, tests pass fakes) */
export interface RemoteDeps {
  scheduleEnabled: () => boolean
  /** end the rest and start the next timed run (after a block: forget the bad runs first); returns the schedule's own note */
  runDownloads: () => Promise<string>
  stopDownloads: () => void
  startParties: (scope: RemoteScope) => { ok: true } | { ok: false; error: string }
  stopParties: () => void
  /** forget the names with no STIR and mark their cases; how many cases are waiting */
  markRecheck: () => { cases: number; names: number }
}

export async function runRemoteCommand(c: RemoteCommand, d: RemoteDeps): Promise<{ ok: boolean; note: string }> {
  switch (c.kind) {
    case 'downloads_run': {
      if (!d.scheduleEnabled()) return { ok: false, note: 'Yuklash jadvali oʻchirilgan: ilovada Qarorlar › «Avtomatik yuklash jadvali» ni yoqing' }
      const note = await d.runDownloads()
      return { ok: true, note: note || 'Yuklash yurishi boshlandi' }
    }
    case 'downloads_stop':
      d.stopDownloads()
      return { ok: true, note: 'Yuklash toʻxtatildi (jadval keyingi yurishda yana boshlashi mumkin)' }
    case 'parties_start': {
      const r = d.startParties(c.scope ?? 'downloaded')
      return r.ok ? { ok: true, note: `Tomonlarni aniqlash boshlandi (${c.scope === 'all' ? 'hamma qarorlar' : c.scope === 'recheck' ? 'qayta tekshirish' : 'yuklangan qarorlar'})` } : { ok: false, note: r.error }
    }
    case 'parties_stop':
      d.stopParties()
      return { ok: true, note: 'Tomonlarni aniqlash pauzaga qoʻyildi' }
    case 'parties_recheck': {
      const m = d.markRecheck()
      if (m.cases === 0) return { ok: true, note: 'Qayta tekshiriladigan ish yoʻq: STIRsiz kompaniya topilmadi' }
      const r = d.startParties('recheck')
      return r.ok ? { ok: true, note: `${m.cases} ta ish (${m.names} ta nom) qayta tekshirilmoqda` } : { ok: false, note: `${m.cases} ta ish belgilandi, lekin boshlab boʻlmadi: ${r.error}` }
    }
  }
}

/** the real thing: the same functions the buttons call (imported when needed: this file is loaded by the link poller, which must not pull the whole order stack at start-up) */
export async function realDeps(): Promise<RemoteDeps> {
  const [{ schedule, scheduleConfig }, { downloadJob }, { partyJob }, { recheckUnconfirmed }] = await Promise.all([
    import('@/lib/public-orders/download-schedule-real'),
    import('@/lib/public-orders/download-job-real'),
    import('@/lib/public-orders/party-job-real'),
    import('@/lib/public-orders/party-store'),
  ])
  return {
    scheduleEnabled: () => scheduleConfig().enabled,
    runDownloads: async () => {
      const sch = schedule()
      await sch.ready()
      sch.release()
      if (sch.state().phase === 'blocked') await sch.reset()
      else await sch.runNow()
      await sch.tick()
      return scheduleBrief(scheduleConfig(), sch.state()).note
    },
    stopDownloads: () => downloadJob().stop(),
    startParties: (scope) => partyJob().start(scope),
    stopParties: () => partyJob().stop(),
    markRecheck: () => recheckUnconfirmed(),
  }
}

/** what the app tells the bot about its long jobs in every «anything for me?» (a few numbers and a sentence each): the admin sees them on his phone */
export interface JobsBrief {
  remote: boolean
  download: { phase: string; done: number; total: number; ok: number; note: string }
  parties: { phase: string; scope: string; done: number; total: number; parties: number; unconfirmed: number; etaSec: number; note: string }
}

export async function jobsBrief(remote: boolean): Promise<JobsBrief> {
  const [{ downloadJob }, { partyJob }] = await Promise.all([import('@/lib/public-orders/download-job-real'), import('@/lib/public-orders/party-job-real')])
  const d = downloadJob().state()
  const p: PartiesJobState = partyJob().state()
  return {
    remote,
    download: { phase: d.phase, done: d.done, total: d.total, ok: d.ok, note: d.note.slice(0, 160) },
    parties: { phase: p.phase, scope: p.scope, done: p.done, total: p.total, parties: p.parties, unconfirmed: p.unconfirmed, etaSec: p.etaSec, note: p.note.slice(0, 160) },
  }
}
