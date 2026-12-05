import { describe, expect, mock, test } from 'bun:test'
import { ManualDownloadRequired, NotPdfError, type OrderPdf } from '../order-pdf'

mock.module('server-only', () => ({}))
const { createDownloadJob, OUTAGE_STEPS_MS } = await import('../download-job')

const ID = (n: number) => `0000000${n}-1111-2222-3333-444444444444`
const ok: OrderPdf = { saved: true, bytes: new Uint8Array(), filename: null, cached: false }

function rig(behaviour: (id: string, attempt: number) => Promise<OrderPdf> | OrderPdf) {
  const calls: string[] = []
  const attempts = new Map<string, number>()
  const purged: Array<[string, string]> = []
  const onDisk = new Set<string>()
  const job = createDownloadJob({
    load: async (id) => {
      calls.push(id)
      const n = (attempts.get(id) ?? 0) + 1
      attempts.set(id, n)
      return behaviour(id, n)
    },
    has: async (id) => onDisk.has(id),
    describe: async (id) => ({ caseNumber: `2-1-25/${id.slice(7, 8)}`, instance: 'Birinchi instansiya' }),
    purge: async (id, c) => void purged.push([id, c]),
  })
  return { job, calls, purged, onDisk, attempts }
}

describe('several lanes: the next orders are downloaded while this one is looked at, the results are used IN ORDER', () => {
  function lanesRig(lanes: number, behaviour: (id: string, n: number) => Promise<OrderPdf> | OrderPdf) {
    let inFlight = 0
    let max = 0
    const started: string[] = []
    const job = createDownloadJob({
      lanes: () => lanes,
      load: async (id) => {
        started.push(id)
        inFlight++
        max = Math.max(max, inFlight)
        try {
          await new Promise((r) => setTimeout(r, 5))
          return await behaviour(id, started.length)
        } finally {
          inFlight--
        }
      },
      has: async () => false,
      describe: async (id) => ({ caseNumber: `2-1-25/${id.slice(7, 8)}`, instance: 'x' }),
      purge: async () => {},
    })
    return { job, started, max: () => max }
  }
  test('with 3 lanes up to three are in flight at once; with 1 only one; the counts are the same', async () => {
    for (const lanes of [1, 3]) {
      const r = lanesRig(lanes, () => ok)
      r.job.start([1, 2, 3, 4, 5, 6, 7].map(ID))
      await r.job.settled()
      expect(r.max()).toBe(lanes)
      expect(r.job.state()).toMatchObject({ phase: 'done', total: 7, done: 7, ok: 7, problems: [] })
    }
  })
  test('a failure is reported against ITS order, in order, and the run goes on', async () => {
    const r = lanesRig(3, (id) => {
      if (id === ID(3)) throw new Error('boom')
      return ok
    })
    r.job.start([1, 2, 3, 4, 5].map(ID))
    await r.job.settled()
    const st = r.job.state()
    expect(st).toMatchObject({ phase: 'done', ok: 4, done: 5 })
    expect(st.problems.map((p) => [p.pdfId, p.message])).toEqual([[ID(3), 'boom']])
  })
  test('the firewall refusing something while several go at once puts the rest of the run on ONE lane', async () => {
    const r = lanesRig(4, (id) => {
      if (id === ID(2)) throw new Error('HTTP 500 Web Page Blocked! attack_ID 123')
      return ok
    })
    r.job.start([1, 2, 3, 4, 5, 6, 7, 8].map(ID))
    await r.job.settled()
    const texts = r.job.state().log.map((l) => l.text)
    expect(texts.some((t) => /bittadan yuklanadi/.test(t))).toBe(true)
    expect(r.job.state().done).toBe(8)
  })
})

describe('the download job', () => {
  test('saves every order in turn and reports the counts', async () => {
    const r = rig(() => ok)
    expect(r.job.start([ID(1), ID(2), ID(3)])).toEqual({ ok: true })
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ phase: 'done', total: 3, done: 3, ok: 3, removed: 0, deferred: 0, problems: [] })
    expect(r.calls).toEqual([ID(1), ID(2), ID(3)])
  })
  test('a file already on disk is not downloaded again', async () => {
    const r = rig(() => ok)
    r.onDisk.add(ID(2))
    r.job.start([ID(1), ID(2)])
    await r.job.settled()
    expect(r.calls).toEqual([ID(1)])
    expect(r.job.state()).toMatchObject({ done: 2, ok: 1 })
  })
  test('«Fayl PDF emas»: asked once more; a second miss removes the order from the metadata and the rest goes on', async () => {
    const r = rig((id) => {
      if (id === ID(2)) throw new NotPdfError()
      return ok
    })
    r.job.start([ID(1), ID(2), ID(3)])
    await r.job.settled()
    const s = r.job.state()
    expect(r.attempts.get(ID(2))).toBe(2)
    expect(r.purged).toEqual([[ID(2), '2-1-25/2']])
    expect(s).toMatchObject({ phase: 'done', ok: 2, removed: 1, done: 3 })
    expect(s.problems).toEqual([expect.objectContaining({ pdfId: ID(2), kind: 'removed', caseNumber: '2-1-25/2' })])
  })
  test('a real file of another kind (Word, an image) is NEVER removed: listed with what it is, and the job goes on', async () => {
    const r = rig((id) => {
      if (id === ID(1)) throw new NotPdfError(Buffer.from('PK\x03\x04 word/document.xml', 'latin1'))
      return ok
    })
    r.job.start([ID(1), ID(2)])
    await r.job.settled()
    expect(r.purged).toEqual([])
    expect(r.job.state()).toMatchObject({ ok: 1, removed: 0 })
    expect(r.job.state().problems).toEqual([expect.objectContaining({ kind: 'other', message: expect.stringContaining('Word hujjati') })])
  })
  test('an error page twice: removed, and the report says what the site sent', async () => {
    const r = rig(() => {
      throw new NotPdfError(Buffer.from('{"message":"Fayl topilmadi"}'))
    })
    r.job.start([ID(1)])
    await r.job.settled()
    expect(r.purged).toHaveLength(1)
    expect(r.job.state().problems[0]!.message).toContain('JSON javob')
    expect(r.job.state().problems[0]!.message).toContain('Fayl topilmadi')
  })
  test('a second attempt that works is a plain success: nothing is removed', async () => {
    const r = rig((_id, n) => {
      if (n === 1) throw new NotPdfError()
      return ok
    })
    r.job.start([ID(1)])
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ ok: 1, removed: 0, problems: [] })
    expect(r.purged).toEqual([])
  })
  test('one order refused: it is listed with the way out and skipped, the NEXT one is a probe (the loader\'s rest is reopened) and the job goes on', async () => {
    const probes: boolean[] = []
    const job = createDownloadJob({
      load: async (id, probe) => {
        probes.push(probe)
        if (id === ID(2)) throw new ManualDownloadRequired('captcha')
        return ok
      },
      has: async () => false,
      describe: async (id) => ({ caseNumber: `2-1-25/${id.slice(7, 8)}`, instance: '' }),
      purge: async () => {},
    })
    job.start([ID(1), ID(2), ID(3), ID(4)])
    await job.settled()
    const s = job.state()
    expect(probes).toEqual([false, false, true, false]) // only the order right after a refusal is a probe
    expect(s).toMatchObject({ phase: 'done', ok: 3, deferred: 0, done: 4 })
    expect(s.problems).toEqual([expect.objectContaining({ pdfId: ID(2), kind: 'manual' })])
    expect(s.problems[0]!.message).toContain('HAR')
  })
  test('refused three times in a row: the site is closed for now, the rest is deferred (no more captchas burnt) and the job ends', async () => {
    const r = rig((id) => {
      if (id !== ID(1)) throw new ManualDownloadRequired('captcha')
      return ok
    })
    r.job.start([ID(1), ID(2), ID(3), ID(4), ID(5), ID(6)])
    await r.job.settled()
    const s = r.job.state()
    expect(r.calls).toEqual([ID(1), ID(2), ID(3), ID(4)]) // 5 and 6 never asked
    expect(s).toMatchObject({ phase: 'done', ok: 1, deferred: 2 })
    expect(s.problems.map((p) => p.kind)).toEqual(['manual', 'manual', 'manual'])
  })
  test('a success in between resets the count: refused, fine, refused, fine never gives up', async () => {
    const r = rig((id) => {
      if (Number(id.slice(7, 8)) % 2 === 0) throw new ManualDownloadRequired('captcha')
      return ok
    })
    r.job.start([ID(1), ID(2), ID(3), ID(4), ID(5), ID(6), ID(7)])
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ ok: 4, deferred: 0, done: 7 })
    expect(r.job.state().problems).toHaveLength(3)
  })
  test('any other failure is listed and skipped; the job goes on', async () => {
    const r = rig((id) => {
      if (id === ID(1)) throw new Error('HTTP 502')
      return ok
    })
    r.job.start([ID(1), ID(2)])
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ ok: 1, done: 2, removed: 0 })
    expect(r.job.state().problems).toEqual([expect.objectContaining({ kind: 'other', message: 'HTTP 502' })])
    expect(r.purged).toEqual([])
  })
  test('the SAME failure three orders in a row is not about the orders: the rest is left, the reason is said once; a different one in between resets', async () => {
    const r = rig(() => {
      throw new Error('hech bir yoʻl ishlamadi · bu worker eski')
    })
    r.job.start([ID(1), ID(2), ID(3), ID(4), ID(5)])
    await r.job.settled()
    const s = r.job.state()
    expect(r.calls).toEqual([ID(1), ID(2), ID(3)])
    expect(s).toMatchObject({ phase: 'done', ok: 0, deferred: 2 })
    expect(s.note).toContain('bu worker eski')
    expect(s.problems).toHaveLength(3)
    const mixed = rig((id) => {
      throw new Error(Number(id.slice(7, 8)) % 2 ? 'A' : 'B')
    })
    mixed.job.start([ID(1), ID(2), ID(3), ID(4), ID(5)])
    await mixed.job.settled()
    expect(mixed.job.state()).toMatchObject({ deferred: 0, done: 5, note: '' })
  })
  test('the same failure with the routes listed in a different order each time (the rotation) is still the SAME failure: the job stops after three, with the reason once', async () => {
    const orders = [['a: x', 'b: y', 'c: z'], ['c: z', 'a: x', 'b: y'], ['b: y', 'c: z', 'a: x']]
    let n = 0
    const r = rig(() => {
      throw new Error(`hech bir yoʻl ishlamadi · ${orders[n++ % 3]!.join(' · ')}`)
    })
    r.job.start([ID(1), ID(2), ID(3), ID(4), ID(5)])
    await r.job.settled()
    expect(r.calls).toEqual([ID(1), ID(2), ID(3)])
    expect(r.job.state()).toMatchObject({ deferred: 2 })
    expect(r.job.state().note).toContain('bir xil sabab')
  })
  test('a used-up VLM quota or an out-of-date worker is certain to be the same for every order: the job stops at the FIRST', async () => {
    const r = rig(() => {
      throw new Error('hech bir yoʻl ishlamadi · bu kompyuter: dam olmoqda (token olinmadi: VLM kvotasi tugagan (gemini): Sozlamalar › Captcha da boshqa kalit qoʻshing)')
    })
    r.job.start([ID(1), ID(2), ID(3)])
    await r.job.settled()
    expect(r.calls).toEqual([ID(1)])
    expect(r.job.state()).toMatchObject({ deferred: 2 })
    expect(r.job.state().note).toContain('VLM kvotasi tugagan')
  })
  test('a file that arrived but could not be kept stops the job and says why', async () => {
    const r = rig((id) => (id === ID(1) ? { ...ok, saved: false, saveError: 'disk toʻla' } : ok))
    r.job.start([ID(1), ID(2)])
    await r.job.settled()
    expect(r.calls).toEqual([ID(1)])
    expect(r.job.state().note).toContain('disk toʻla')
  })
  test('stop ends after the order in flight; a second start while running is refused; clear dismisses the report', async () => {
    let release!: () => void
    const gate = new Promise<void>((res) => (release = res))
    const r = rig(async (id) => {
      if (id === ID(1)) await gate
      return ok
    })
    expect(r.job.start([ID(1), ID(2), ID(3)])).toEqual({ ok: true })
    expect(r.job.start([ID(4)])).toEqual({ ok: false, error: 'Yuklash allaqachon ketmoqda' })
    r.job.stop()
    release()
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ phase: 'stopped', ok: 1 })
    expect(r.calls).toEqual([ID(1)])
    r.job.clear()
    expect(r.job.state().phase).toBe('idle')
  })
  test('ids are checked: malformed ones are dropped, repeats counted once, an empty list is refused', async () => {
    const r = rig(() => ok)
    expect(r.job.start(['../x', 'nope'])).toEqual({ ok: false, error: 'Yuklanadigan qaror yoʻq' })
    expect(r.job.start([ID(1), ID(1).toUpperCase(), ID(2)])).toEqual({ ok: true })
    await r.job.settled()
    expect(r.job.state().total).toBe(2)
  })
})

describe('a file the site does not have', () => {
  const missing = (): never => {
    throw new NotPdfError(Buffer.from('{"status":500,"message":"StorageFileNotFoundException","path":"/doc/depersonalized/741240b2-884b-4fc"}'))
  }
  test('is asked ONCE (a second try only burns a captcha), removed, and reported as «missing»', async () => {
    let calls = 0
    const r = rig(() => {
      calls++
      return missing()
    })
    r.job.start([ID(1)])
    await r.job.settled()
    expect(calls).toBe(1)
    expect(r.purged).toHaveLength(1)
    expect(r.job.state()).toMatchObject({ removed: 1 })
    expect(r.job.state().problems).toEqual([expect.objectContaining({ kind: 'missing', message: expect.stringContaining('omborida fayl yoʻq') })])
  })
  test('the next order is still tried', async () => {
    const r = rig((id) => (id === ID(1) ? missing() : ok))
    r.job.start([ID(1), ID(2)])
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ ok: 1, removed: 1 })
  })
})

describe('the hooks for what comes after a download', () => {
  function hooked(over: { afterSaved?: (id: string) => Promise<void>; load?: (id: string) => OrderPdf }) {
    const saved: string[] = []
    let runs = 0
    const job = createDownloadJob({
      load: async (id) => over.load?.(id) ?? ok,
      has: async () => false,
      describe: async () => ({ caseNumber: '2-1-25/1', instance: 'x' }),
      purge: async () => {},
      afterSaved: async (id) => {
        saved.push(id)
        await over.afterSaved?.(id)
      },
      afterRun: () => void runs++,
    })
    return { job, saved, runs: () => runs }
  }
  test('afterSaved is told of each saved order, and afterRun once when the run ended by itself', async () => {
    const r = hooked({})
    r.job.start([ID(1), ID(2)])
    await r.job.settled()
    expect(r.saved).toEqual([ID(1), ID(2)])
    expect(r.runs()).toBe(1)
  })
  test('a failing afterSaved never stops the download', async () => {
    const r = hooked({ afterSaved: async () => { throw new Error('boom') } })
    r.job.start([ID(1), ID(2)])
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ phase: 'done', ok: 2 })
  })
  test('afterRun is NOT called when the person stopped the run', async () => {
    let stopNow = () => {}
    const r = hooked({ afterSaved: async () => stopNow() })
    stopNow = () => r.job.stop()
    r.job.start([ID(1), ID(2), ID(3)])
    await r.job.settled()
    expect(r.job.state().phase).toBe('stopped')
    expect(r.runs()).toBe(0)
  })
})


describe('the captcha readers\' daily quota is used up', () => {
  const quota = (): never => {
    throw new Error('public.sud.uz file: hech bir yoʻl ishlamadi · bu kompyuter: dam olmoqda (token olinmadi: VLM kvotasi tugagan (gemini ••••B3HA): kuting)')
  }
  function waiting(back: number | null, behaviour: (id: string, attempt: number, clock: () => number) => OrderPdf) {
    let t = 1_000_000
    const slept: number[] = []
    const calls: string[] = []
    const job = createDownloadJob({
      load: async (id) => {
        calls.push(id)
        return behaviour(id, calls.length, () => t)
      },
      has: async () => false,
      describe: async () => ({ caseNumber: '2-1-25/1', instance: 'x' }),
      purge: async () => {},
      quotaBackAt: () => (back !== null && t < back ? back : null),
      sleep: async (ms) => {
        slept.push(ms)
        t += ms
      },
      now: () => t,
    })
    return { job, slept, calls, clock: () => t }
  }
  test('a manual run WAITS for the time it is back and goes on with the SAME order: nothing is reported as failed', async () => {
    const back = 1_000_000 + 3 * 3_600_000
    const r = waiting(back, (id, n) => (n === 1 ? quota() : ok))
    r.job.start([ID(1), ID(2)])
    await r.job.settled()
    expect(r.calls).toEqual([ID(1), ID(1), ID(2)]) // the first order is tried again, then the next
    expect(r.job.state()).toMatchObject({ phase: 'done', ok: 2, problems: [], deferred: 0, resumeAt: 0, note: '' })
    expect(r.clock()).toBeGreaterThanOrEqual(back)
  })
  test('the time the job waits may come from an async source (the local reader\'s rest: minutes, not the quota\'s day)', async () => {
    let t = 1_000_000
    const rest = t + 20 * 60_000
    let calls = 0
    const job = createDownloadJob({
      load: async () => {
        calls++
        return calls === 1 ? quota() : ok
      },
      has: async () => false,
      describe: async () => ({ caseNumber: '2-1-25/1', instance: 'x' }),
      purge: async () => {},
      quotaBackAt: async () => (t < rest ? rest : null),
      sleep: async (ms) => void (t += ms),
      now: () => t,
    })
    job.start([ID(1), ID(2)])
    await job.settled()
    expect(job.state()).toMatchObject({ phase: 'done', ok: 2, problems: [] })
    expect(t).toBeGreaterThanOrEqual(rest)
    expect(t).toBeLessThan(rest + 60_000) // it waited the 20 minutes, not a day
  })
  test('the run keeps its own journal: the wait for the quota, the resume, the end, and a stamp of the last activity', async () => {
    const back = 1_000_000 + 3 * 3_600_000
    const r = waiting(back, (id, n) => (n === 1 ? quota() : ok))
    r.job.start([ID(1), ID(2)])
    await r.job.settled()
    const st = r.job.state()
    const texts = st.log.map((l) => l.text)
    expect(texts[0]).toMatch(/^Boshlandi: 2 ta qaror/)
    expect(texts.some((t) => /VLM kvotasi tugagan: .* da oʻzi davom etadi/.test(t))).toBe(true)
    expect(texts.some((t) => /VLM kvotasi tiklandi/.test(t))).toBe(true)
    expect(texts.at(-1)).toMatch(/^Tugadi: 2 ta yuklandi/)
    expect(st.activeAt).toBeGreaterThan(1_000_000)
  })
  test('the journal keeps the last 60 lines only', async () => {
    const r = rig(() => { throw new Error('boom') })
    r.job.start(Array.from({ length: 200 }, (_, i) => `${String(i).padStart(8, '0')}-1111-2222-3333-444444444444`))
    await r.job.settled()
    expect(r.job.state().log.length).toBeLessThanOrEqual(60)
  })
  test('while it waits the state says when it goes on, and «stop» ends the wait', async () => {
    const back = 1_000_000 + 3 * 3_600_000
    let job: ReturnType<typeof createDownloadJob>
    const seen: Array<{ resumeAt: number; note: string }> = []
    let t = 1_000_000
    job = createDownloadJob({
      load: async () => quota(),
      has: async () => false,
      describe: async () => ({ caseNumber: '2-1-25/1', instance: 'x' }),
      purge: async () => {},
      quotaBackAt: () => back,
      sleep: async (ms) => {
        const s = job.state()
        seen.push({ resumeAt: s.resumeAt, note: s.note })
        t += ms
        job.stop()
      },
      now: () => t,
    })
    job.start([ID(1), ID(2)])
    await job.settled()
    expect(seen[0]!.resumeAt).toBe(back)
    expect(seen[0]!.note).toContain('VLM kvotasi tugagan')
    expect(seen[0]!.note).toContain('oʻzi davom etadi')
    expect(job.state().phase).toBe('stopped')
  })
  test('a TIMED run that would end before the quota is back stops at once and tells the schedule when to go on', async () => {
    const back = 1_000_000 + 3 * 3_600_000
    const r = waiting(back, () => quota())
    r.job.start([ID(1), ID(2), ID(3)], { until: 1_000_000 + 3_600_000 })
    await r.job.settled()
    expect(r.calls).toEqual([ID(1)]) // one probe, not three orders burnt
    expect(r.slept).toEqual([])
    expect(r.job.state()).toMatchObject({ resumeAt: back, deferred: 3, problems: [] })
  })
  test('with no known time the old behaviour stays: stop at the first one and report the reason', async () => {
    const r = waiting(null, () => quota())
    r.job.start([ID(1), ID(2), ID(3)])
    await r.job.settled()
    expect(r.calls).toEqual([ID(1)])
    expect(r.job.state().note).toContain('sabab hamma qarorlar uchun bir xil')
    expect(r.job.state().resumeAt).toBe(0)
  })
})

describe('the local reader could not solve a captcha while every model is out', () => {
  const missed = (): never => {
    throw new Error('public.sud.uz file: hech bir yoʻl ishlamadi · bu kompyuter: Mahalliy oʻqigich captchani yecha olmadi (model kvotasi tugagan): qaror keyinroq qayta uriniladi')
  }
  test('the order is SKIPPED and the job goes on with the next one: a run of misses never stops it, a solved one is downloaded', async () => {
    const order: string[] = []
    const r = rig((id) => {
      order.push(id)
      return [2, 4, 5, 6].some((n) => id === ID(n)) ? missed() : ok // 1 and 3 and 7 are solved, the others missed (four in a row-ish)
    })
    r.job.start([ID(1), ID(2), ID(3), ID(4), ID(5), ID(6), ID(7)])
    await r.job.settled()
    expect(order).toEqual([ID(1), ID(2), ID(3), ID(4), ID(5), ID(6), ID(7)]) // every order was tried
    const st = r.job.state()
    expect(st).toMatchObject({ phase: 'done', ok: 3, done: 7, deferred: 0, resumeAt: 0 })
    expect(st.problems).toHaveLength(4) // the four skipped ones are listed, to be tried again later
    expect(st.problems.every((p) => /Mahalliy oʻqigich/.test(p.message))).toBe(true)
  })
})


describe('the site itself is down (HTTP 502 / 503 / 504)', () => {
  const gateway = (code = 502): never => {
    throw new Error(`public.sud.uz file: HTTP ${code} (bu kompyuter) <html><head><title>${code} Bad Gateway</title></head></html>`)
  }
  function rigOutage(behaviour: (id: string, n: number) => OrderPdf) {
    let t = 1_000_000
    const slept: number[] = []
    const calls: string[] = []
    const job = createDownloadJob({
      load: async (id) => {
        calls.push(id)
        return behaviour(id, calls.length)
      },
      has: async () => false,
      describe: async () => ({ caseNumber: '2-1-25/1', instance: 'x' }),
      purge: async () => {},
      sleep: async (ms) => {
        slept.push(ms)
        t += ms
      },
      now: () => t,
    })
    return { job, slept, calls, clock: () => t, t0: 1_000_000 }
  }
  test('the SECOND failure in a row makes it wait and try THAT order again: the first one stays listed for a later run', async () => {
    const r = rigOutage((_id, n) => (n <= 2 ? gateway() : ok))
    r.job.start([ID(1), ID(2), ID(3)])
    await r.job.settled()
    expect(r.calls).toEqual([ID(1), ID(2), ID(2), ID(3)])
    const st = r.job.state()
    expect(st).toMatchObject({ phase: 'done', ok: 2, deferred: 0, resumeAt: 0, note: '' })
    expect(st.problems.map((p) => p.pdfId)).toEqual([ID(1)]) // the waited-for order is not a problem; the first, which only failed once, is
    expect(r.slept.reduce((a, b) => a + b, 0)).toBe(OUTAGE_STEPS_MS[0])
  })
  test('the waits grow (2, 5, 10, 15 … minutes) and a success starts them over', async () => {
    // 1 fails, 2 fails (wait 2), 2 fails again (wait 5), 2 is saved; 3 fails, 4 fails (wait 2 again: the steps started over), 4 is saved
    const r = rigOutage((_id, n) => (n === 1 || n === 2 || n === 3 || n === 5 || n === 6 ? gateway(n % 2 ? 503 : 504) : ok))
    r.job.start([ID(1), ID(2), ID(3), ID(4)])
    await r.job.settled()
    expect(r.slept.reduce((a, b) => a + b, 0)).toBe(2 * OUTAGE_STEPS_MS[0]! + OUTAGE_STEPS_MS[1]!)
    expect(r.job.state()).toMatchObject({ phase: 'done', ok: 2 })
  })
  test('a firewall block is NOT an outage: it keeps its own handling and nothing waits', async () => {
    const r = rigOutage(() => {
      throw new Error('public.sud.uz file: HTTP 500 Web Page Blocked! attack_ID 123')
    })
    r.job.start([ID(1), ID(2), ID(3), ID(4)])
    await r.job.settled()
    expect(r.slept).toEqual([])
    expect(r.job.state().resumeAt).toBe(0)
  })
  test('after the last wait it stops like before, with the reason', async () => {
    const r = rigOutage(() => gateway())
    r.job.start([ID(1), ID(2), ID(3), ID(4)])
    await r.job.settled()
    expect(r.slept.length).toBeGreaterThan(0)
    expect(r.slept.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(OUTAGE_STEPS_MS.reduce((a, b) => a + b, 0))
    const st = r.job.state()
    expect(st.phase).not.toBe('running')
    expect(st.note).toContain('HTTP 502')
  })
  test('a TIMED run that would end before the wait is over stops at once and tells the schedule when to go on', async () => {
    const r = rigOutage(() => gateway())
    r.job.start([ID(1), ID(2), ID(3)], { until: 1_000_000 + 60_000 })
    await r.job.settled()
    expect(r.calls).toEqual([ID(1), ID(2)]) // the second failure starts the wait, which does not fit
    expect(r.slept).toEqual([])
    expect(r.job.state().resumeAt).toBe(1_000_000 + OUTAGE_STEPS_MS[0]!)
    expect(r.job.state().deferred).toBe(2)
  })
  test('«stop» ends the wait', async () => {
    let job: ReturnType<typeof createDownloadJob>
    let t = 1_000_000
    job = createDownloadJob({
      load: async () => gateway(),
      has: async () => false,
      describe: async () => ({ caseNumber: '2-1-25/1', instance: 'x' }),
      purge: async () => {},
      sleep: async (ms) => {
        t += ms
        job.stop()
      },
      now: () => t,
    })
    job.start([ID(1), ID(2)])
    await job.settled()
    expect(job.state().phase).toBe('stopped')
    expect(job.state().resumeAt).toBe(0)
  })
})
