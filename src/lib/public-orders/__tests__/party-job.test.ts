import { describe, expect, test } from 'bun:test'
import { createPartyJob, resolveFree, type CaseRef, type DetailResult, type LookupResult } from '../party-job'
import { PARTY_MAX_AHEAD, type NameMatch, type PartyInput, type ResolvedParty } from '@/core/order-parties'

const ref = (n: number): CaseRef => ({ caseNumber: `4-1001-2600/${n}`, court: 'economic' })
const P = (role: PartyInput['role'], name: string, tin = ''): PartyInput => ({ role, name, tin })

function rig(opts: { cases: CaseRef[]; detail?: (c: CaseRef) => DetailResult; lookup?: (name: string) => LookupResult; known?: Record<string, string> }) {
  const saved = new Map<string, { parties: ResolvedParty[]; state: string; note: string }>()
  const looked: string[] = []
  const slept: number[] = []
  const gate: { rest: ((s: AbortSignal) => Promise<void>) | null } = { rest: null }
  const job = createPartyJob({
    list: async () => opts.cases,
    due: (n) => !saved.has(n) || saved.get(n)!.state === 'error',
    detail: async (c) => opts.detail?.(c) ?? { kind: 'found', parties: [P('plaintiff', 'ANOR BANK AJ'), P('defendant', 'ULTRA MAX MCHJ')], fromStore: false },
    known: (name) => opts.known?.[name] ?? null,
    lookup: async (name) => {
      looked.push(name)
      return opts.lookup?.(name) ?? { match: { kind: 'found', tin: '300000001', conf: 'exact', orgName: name }, cached: false }
    },
    save: (c, parties, state, note) => void saved.set(c.caseNumber, { parties, state, note }),
    sleep: async (ms, signal) => {
      slept.push(ms)
      if (gate.rest) await gate.rest(signal)
    },
  })
  return { job, saved, looked, slept, gate }
}

describe('the parties of a case', () => {
  test('a company is looked up on orginfo, a person is not, a scraped company of ours is taken as it is, the STIR the court gave is kept', async () => {
    const r = rig({
      cases: [ref(1)],
      detail: () => ({ kind: 'found', fromStore: false, parties: [P('plaintiff', 'KARIMOV A.'), P('defendant', 'ULTRA MAX MCHJ'), P('defendant', 'ANOR BANK AJ'), P('third', 'GIVEN MCHJ', '207275139')] }),
      known: { 'ANOR BANK AJ': '207275139' },
    })
    r.job.start('all')
    await r.job.settled()
    const parts = r.saved.get(ref(1).caseNumber)!.parties
    expect(parts.map((p) => [p.name, p.tin, p.tinSrc, p.conf])).toEqual([
      ['KARIMOV A.', '', '', ''],
      ['ULTRA MAX MCHJ', '300000001', 'orginfo', 'exact'],
      ['ANOR BANK AJ', '207275139', 'known', 'known'],
      ['GIVEN MCHJ', '207275139', 'case', 'given'],
    ])
    expect(r.looked).toEqual(['ULTRA MAX MCHJ']) // one company asked; the person, our own company and the given STIR were not
    expect(r.job.state()).toMatchObject({ phase: 'done', total: 1, done: 1, found: 1, parties: 4, withTin: 3 })
  })

  test('a name orginfo does not know or cannot choose is saved WITHOUT a STIR and counted as unconfirmed', async () => {
    const r = rig({ cases: [ref(1)], lookup: (name) => ({ match: name.startsWith('ULTRA') ? { kind: 'none' } : { kind: 'ambiguous', candidates: ['1 A', '2 A'] }, cached: false }) })
    r.job.start('all')
    await r.job.settled()
    const parts = r.saved.get(ref(1).caseNumber)!.parties
    expect(parts.map((p) => [p.tin, p.conf])).toEqual([['', 'ambiguous'], ['', 'none']])
    expect(r.job.state()).toMatchObject({ withTin: 0, unconfirmed: 2 })
  })

  test('the pace: a case page and each uncached orginfo search are followed by a rest; a cached name and a stored page are not', async () => {
    const cached = rig({ cases: [ref(1)], lookup: () => ({ match: { kind: 'none' }, cached: true }), detail: () => ({ kind: 'found', fromStore: true, parties: [P('plaintiff', 'ANOR BANK AJ')] }) })
    cached.job.start('all')
    await cached.job.settled()
    expect(cached.slept).toEqual([])
    const net = rig({ cases: [ref(1)], detail: () => ({ kind: 'found', fromStore: false, parties: [P('plaintiff', 'ANOR BANK AJ')] }) })
    net.job.start('all')
    await net.job.settled()
    expect([...net.slept].sort((a, b) => a - b)).toEqual([1_200, 4_000]) // the court lane rests 1.2 s after the page, the orginfo lane 4 s after its search
  })
})

describe('cases the court has no page for, and failures', () => {
  test('absent is recorded and does not stop the run', async () => {
    const r = rig({ cases: [ref(1), ref(2)], detail: (c) => (c.caseNumber.endsWith('/1') ? { kind: 'absent' } : { kind: 'found', fromStore: true, parties: [P('plaintiff', 'KARIMOV A.')] }) })
    r.job.start('all')
    await r.job.settled()
    expect(r.saved.get(ref(1).caseNumber)!.state).toBe('absent')
    expect(r.job.state()).toMatchObject({ phase: 'done', absent: 1, found: 1, done: 2 })
  })

  test('five failures in a row stop the run with the reason; the failed cases are saved as «error» (tried again later), nothing is lost', async () => {
    const r = rig({ cases: Array.from({ length: 9 }, (_, i) => ref(i + 1)), detail: () => ({ kind: 'error', message: 'jadvalapi HTTP 502' }) })
    r.job.start('all')
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ phase: 'error', failed: 5 })
    expect(r.job.state().note).toContain('502')
    expect([...r.saved.values()].every((x) => x.state === 'error')).toBe(true)
    expect(r.saved.size).toBe(5)
  })

  test('orginfo failing marks the case «error», never «done» (a done case is not looked at again)', async () => {
    const r = rig({ cases: [ref(1)], lookup: () => ({ error: 'orginfo HTTP 503' }) })
    r.job.start('all')
    await r.job.settled()
    expect(r.saved.get(ref(1).caseNumber)).toMatchObject({ state: 'error', parties: [] })
    expect(r.saved.get(ref(1).caseNumber)!.note).toContain('orginfo')
  })

  test('one success clears the run of failures', async () => {
    let n = 0
    const r = rig({ cases: Array.from({ length: 12 }, (_, i) => ref(i + 1)), detail: () => (++n % 3 === 0 ? { kind: 'found', fromStore: true, parties: [P('plaintiff', 'KARIMOV A.')] } : { kind: 'error', message: 'x' }) })
    r.job.start('all')
    await r.job.settled()
    expect(r.job.state().phase).toBe('done')
  })
})

describe('pause and go on', () => {
  test('a pause ends a rest at once; starting again does only what is left', async () => {
    const r = rig({ cases: [ref(1), ref(2), ref(3)] })
    r.gate.rest = (signal) => new Promise((res) => signal.addEventListener('abort', () => res()))
    r.job.start('all')
    await new Promise((res) => setTimeout(res, 20)) // resting after the first case's lookups
    r.job.stop()
    await r.job.settled()
    expect(r.job.state().phase).toBe('stopped')
    const doneBefore = [...r.saved.keys()].filter((k) => r.saved.get(k)!.state === 'done').length
    expect(doneBefore).toBeLessThan(3)
    r.gate.rest = null
    r.job.start('all')
    await r.job.settled()
    expect([...r.saved.values()].filter((x) => x.state === 'done')).toHaveLength(3)
    expect(r.job.state()).toMatchObject({ phase: 'done', total: 3 - doneBefore })
  })

  test('nothing to do says so, and a second start while running is refused', async () => {
    const r = rig({ cases: [] })
    r.job.start('downloaded')
    await r.job.settled()
    expect(r.job.state().note).toContain('allaqachon')
    const busy = rig({ cases: [ref(1)] })
    busy.gate.rest = () => new Promise(() => {})
    busy.job.start('all')
    expect(busy.job.start('all').ok).toBe(false)
    busy.job.stop()
  })
})

describe('what needs no request (the rule the free pass after a download and the job share)', () => {
  const known = (n: string) => (n === 'ANOR BANK AJ' ? '207275139' : null)
  const cached = (n: string): NameMatch | null => (n === 'ALFA MCHJ' ? { kind: 'found', tin: '111111111', conf: 'exact', orgName: 'ALFA MCHJ' } : n === 'LOST MCHJ' ? { kind: 'none' } : null)
  test('the court gave a STIR, a person, a company of ours, a name asked before', () => {
    expect(resolveFree(P('plaintiff', 'X MCHJ', '300000001'), 0, { known })).toMatchObject({ tin: '300000001', conf: 'given', tinSrc: 'case' })
    expect(resolveFree(P('defendant', 'Karimov Anvar Bakhtiyorovich'), 1, { known })).toMatchObject({ tin: '', kind: 'person' })
    expect(resolveFree(P('defendant', 'ANOR BANK AJ'), 0, { known })).toMatchObject({ tin: '207275139', conf: 'known', tinSrc: 'known' })
    expect(resolveFree(P('defendant', 'ALFA MCHJ'), 0, { known, cached })).toMatchObject({ tin: '111111111', conf: 'exact', tinSrc: 'orginfo' })
    expect(resolveFree(P('defendant', 'LOST MCHJ'), 0, { known, cached })).toMatchObject({ tin: '', conf: 'none' })
  })
  test('a company never asked needs a request: null', () => {
    expect(resolveFree(P('defendant', 'NEW MCHJ'), 0, { known, cached })).toBeNull()
    expect(resolveFree(P('defendant', 'ALFA MCHJ'), 0, { known })).toBeNull() // without a cache the answer is not known
  })
})

describe('the conveyor: one court lane, several orginfo lanes', () => {
  const tick = () => new Promise<void>((r) => setTimeout(r, 0))
  /** a rig whose lookups and rests are held open by hand, so what runs at the same time can be seen */
  function lanesRig(opts: { cases: CaseRef[]; lanes: number; detail?: (c: CaseRef) => DetailResult; lookup?: (name: string) => Promise<LookupResult> }) {
    const saved = new Map<string, { state: string }>()
    const looked: string[] = []
    const detailed: string[] = []
    let inFlight = 0
    let peak = 0
    const job = createPartyJob({
      list: async () => opts.cases,
      due: (n) => !saved.has(n) || saved.get(n)!.state === 'error',
      detail: async (c) => {
        detailed.push(c.caseNumber)
        return opts.detail?.(c) ?? { kind: 'found', fromStore: !!c.stored, parties: [P('defendant', `FIRM ${c.caseNumber.split('/')[1]} MCHJ`)] }
      },
      known: () => null,
      lookup: async (name) => {
        looked.push(name)
        inFlight++
        peak = Math.max(peak, inFlight)
        try {
          return (await opts.lookup?.(name)) ?? { match: { kind: 'found', tin: '300000001', conf: 'exact', orgName: name }, cached: false }
        } finally {
          inFlight--
        }
      },
      save: (c, _p, state) => void saved.set(c.caseNumber, { state }),
      sleep: async () => {},
      lanes: () => opts.lanes,
    })
    return { job, saved, looked, detailed, peak: () => peak }
  }

  test('with 3 lanes three different names are searched AT THE SAME TIME', async () => {
    let release: () => void = () => {}
    const hold = new Promise<void>((r) => (release = r))
    const r = lanesRig({ cases: [1, 2, 3, 4].map((i) => ({ ...ref(i), stored: true })), lanes: 3, lookup: async () => (await hold, { match: { kind: 'none' }, cached: false }) })
    r.job.start('all')
    await tick()
    await tick()
    expect(r.looked).toHaveLength(3)
    expect(r.job.state().lanes).toBe(3)
    release()
    await r.job.settled()
    expect(r.peak()).toBe(3)
    expect(r.saved.size).toBe(4)
    expect(r.job.state()).toMatchObject({ phase: 'done', done: 4, lanes: 0 })
  })

  test('one lane means one search at a time', async () => {
    const r = lanesRig({ cases: [1, 2, 3, 4].map((i) => ({ ...ref(i), stored: true })), lanes: 1, lookup: async () => (await tick(), { match: { kind: 'none' }, cached: false }) })
    r.job.start('all')
    await r.job.settled()
    expect(r.peak()).toBe(1)
  })

  test('the same name in several cases at once is searched ONCE: the other lanes wait for that answer', async () => {
    const r = lanesRig({
      cases: [1, 2, 3].map((i) => ({ ...ref(i), stored: true })),
      lanes: 3,
      detail: () => ({ kind: 'found', fromStore: true, parties: [P('defendant', 'SAME BANK AJ')] }),
      lookup: async () => (await tick(), { match: { kind: 'found', tin: '300000001', conf: 'exact', orgName: 'SAME BANK AJ' }, cached: false }),
    })
    r.job.start('all')
    await r.job.settled()
    expect(r.looked).toEqual(['SAME BANK AJ'])
    expect(r.saved.size).toBe(3)
  })

  test('stored pages are not fetched by the court lane; pages that are missing are, and their names go to the lanes', async () => {
    const cases: CaseRef[] = [{ ...ref(1), stored: true }, ref(2), ref(3)]
    const r = lanesRig({ cases, lanes: 2 })
    r.job.start('all')
    await r.job.settled()
    expect(r.detailed.sort()).toEqual(cases.map((c) => c.caseNumber).sort()) // each case read once
    expect(r.saved.size).toBe(3)
    expect(r.job.state()).toMatchObject({ phase: 'done', done: 3, found: 3 })
  })

  test('the court lane and the orginfo lanes run together: a page is fetched while a name is being searched', async () => {
    let release: () => void = () => {}
    const hold = new Promise<void>((r) => (release = r))
    const r = lanesRig({ cases: [{ ...ref(1), stored: true }, ref(2)], lanes: 1, lookup: async () => (await hold, { match: { kind: 'none' }, cached: false }) })
    r.job.start('all')
    await tick()
    await tick()
    expect(r.looked).toHaveLength(1) // the lane is busy with the stored case's name…
    expect(r.detailed).toContain(ref(2).caseNumber) // …and the court lane has already read the other page
    release()
    await r.job.settled()
  })

  test('the court lane waits when too many fetched pages are waiting for their names', async () => {
    const many = 305
    let release: () => void = () => {}
    const hold = new Promise<void>((r) => (release = r))
    const r = lanesRig({ cases: Array.from({ length: many }, (_, i) => ref(i + 1)), lanes: 1, lookup: async () => (await hold, { match: { kind: 'none' }, cached: false }) })
    r.job.start('all')
    for (let i = 0; i < 10; i++) await tick()
    expect(r.detailed.length).toBeLessThanOrEqual(PARTY_MAX_AHEAD + 2) // one lane holds one case; at most PARTY_MAX_AHEAD wait behind it
    release()
    await r.job.settled()
    expect(r.saved.size).toBe(many)
  })

  test('a failing orginfo drops lanes one by one and then stops after five failures in a row', async () => {
    const r = lanesRig({ cases: Array.from({ length: 12 }, (_, i) => ({ ...ref(i + 1), stored: true })), lanes: 3, lookup: async () => ({ error: 'orginfo HTTP 500' }) })
    r.job.start('all')
    await r.job.settled()
    const s = r.job.state()
    expect(s.phase).toBe('error')
    expect(s.failed).toBeGreaterThanOrEqual(5)
    expect(s.note).toContain('500')
    expect([...r.saved.values()].every((x) => x.state === 'error')).toBe(true) // nothing is marked done: all are tried again later
  })

  test('one lane dropping out does not stop the others: the rest of the queue is still worked through', async () => {
    let n = 0
    const r = lanesRig({ cases: Array.from({ length: 8 }, (_, i) => ({ ...ref(i + 1), stored: true })), lanes: 3, lookup: async () => (++n === 2 || n === 3 ? { error: 'orginfo HTTP 429' } : { match: { kind: 'none' }, cached: false }) })
    r.job.start('all')
    await r.job.settled()
    const s = r.job.state()
    expect(s.phase).toBe('done')
    expect(s.failed).toBe(2)
    expect(s.found).toBe(6)
  })

  test('pause ends everything at once, and starting again does only what is left', async () => {
    const r = lanesRig({ cases: [1, 2, 3, 4, 5, 6].map((i) => ({ ...ref(i), stored: true })), lanes: 3, lookup: () => new Promise(() => {}) }) // never answers
    r.job.start('all')
    await tick()
    r.job.stop()
    await Promise.race([r.job.settled(), new Promise((res) => setTimeout(res, 500))])
    expect(r.job.state().phase).toBe('stopped')
  })
})

describe('the time left is MEASURED, never a fixed figure per case', () => {
  function timed(total: number, lanes = 1) {
    let t = 1_000_000
    const seen: Array<{ done: number; eta: number }> = []
    const job: ReturnType<typeof createPartyJob> = createPartyJob({
      list: async () => Array.from({ length: total }, (_, i) => ({ ...ref(i + 1), stored: true })),
      due: () => true,
      detail: async (c) => ({ kind: 'found', fromStore: true, parties: [P('defendant', `FIRM ${c.caseNumber.split('/')[1]} MCHJ`)] }),
      known: () => null,
      lookup: async () => {
        const s = job.state()
        seen.push({ done: s.done, eta: s.etaSec })
        t += 10_000 // every case takes ten seconds
        return { match: { kind: 'none' }, cached: false }
      },
      save: () => {},
      sleep: async () => {},
      now: () => t,
      lanes: () => lanes,
    })
    return { job, seen }
  }
  test('unknown until a few cases are done, then left × the measured seconds per case; 0 when nothing runs', async () => {
    const r = timed(20)
    expect(r.job.state().etaSec).toBe(0)
    r.job.start('all')
    await r.job.settled()
    expect(r.seen[2]!.eta).toBe(0) // three done: too few to say
    const at8 = r.seen[8]! // eight done, 12 left, one case per ten seconds
    expect(at8).toMatchObject({ done: 8, eta: 120 })
    expect(r.job.state()).toMatchObject({ phase: 'done', etaSec: 0 })
  })
})
