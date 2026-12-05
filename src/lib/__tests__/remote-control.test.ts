import { describe, expect, mock, test } from 'bun:test'
import type { RemoteDeps } from '../remote-control'

mock.module('server-only', () => ({}))
const rc = await import('../remote-control')

const fake = (o: Partial<RemoteDeps> = {}): { d: RemoteDeps; calls: string[] } => {
  const calls: string[] = []
  const d: RemoteDeps = {
    scheduleEnabled: () => true,
    runDownloads: async () => { calls.push('run'); return 'Yuklash boshlandi' },
    stopDownloads: () => { calls.push('stopDl') },
    startParties: (s) => { calls.push(`start:${s}`); return { ok: true } },
    stopParties: () => { calls.push('stopP') },
    markRecheck: () => { calls.push('mark'); return { cases: 3, names: 2 } },
    ...o,
  }
  return { d, calls }
}

describe('what a remote command does', () => {
  test('each command calls the same function its button calls', async () => {
    const { d, calls } = fake()
    expect(await rc.runRemoteCommand({ kind: 'downloads_run' }, d)).toEqual({ ok: true, note: 'Yuklash boshlandi' })
    expect((await rc.runRemoteCommand({ kind: 'downloads_stop' }, d)).ok).toBe(true)
    expect((await rc.runRemoteCommand({ kind: 'parties_start', scope: 'all' }, d)).ok).toBe(true)
    expect((await rc.runRemoteCommand({ kind: 'parties_start' }, d)).ok).toBe(true) // the default scope: the downloaded ones
    expect((await rc.runRemoteCommand({ kind: 'parties_stop' }, d)).ok).toBe(true)
    const r = await rc.runRemoteCommand({ kind: 'parties_recheck' }, d)
    expect(r).toEqual({ ok: true, note: '3 ta ish (2 ta nom) qayta tekshirilmoqda' })
    expect(calls).toEqual(['run', 'stopDl', 'start:all', 'start:downloaded', 'stopP', 'mark', 'start:recheck'])
  })

  test('a switched-off schedule, a job that cannot start and nothing to recheck are said, not hidden', async () => {
    expect(await rc.runRemoteCommand({ kind: 'downloads_run' }, fake({ scheduleEnabled: () => false }).d)).toMatchObject({ ok: false })
    const busy = fake({ startParties: () => ({ ok: false, error: 'Tomonlarni aniqlash allaqachon ketmoqda' }) })
    expect(await rc.runRemoteCommand({ kind: 'parties_start' }, busy.d)).toEqual({ ok: false, note: 'Tomonlarni aniqlash allaqachon ketmoqda' })
    expect((await rc.runRemoteCommand({ kind: 'parties_recheck' }, busy.d)).ok).toBe(false)
    const none = fake({ markRecheck: () => ({ cases: 0, names: 0 }) })
    expect(await rc.runRemoteCommand({ kind: 'parties_recheck' }, none.d)).toMatchObject({ ok: true })
    expect(none.calls).toEqual([]) // nothing marked: nothing started
  })
})
