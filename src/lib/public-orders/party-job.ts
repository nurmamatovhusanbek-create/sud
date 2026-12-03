import { distinctiveName } from '@/core/classify'
import {
  classifyParty,
  IDLE_PARTIES_STATE,
  clampLanes,
  PARTY_CASE_GAP_MS,
  PARTY_MAX_AHEAD,
  PARTY_ORGINFO_GAP_MS,
  type NameMatch,
  type PartiesJobState,
  type PartyInput,
  type ResolvedParty,
} from '@/core/order-parties'

/**
 * THE PARTIES JOB: for each case of the stored orders, in the order of priority (downloaded orders first), read its parties from the court's case page (the stored page
 * when the app already has it: free) and find each company's STIR on orginfo (cached by name: the same defendant is in hundreds of cases). Pure orchestration over injected
 * functions, tested without a network; the real one is `party-job-real`. A CONVEYOR (Dec 2026): ONE court lane reads the pages that are not stored yet (a page every 1.2 s) and puts each into a queue; N orginfo lanes (the person's setting,
 * default 3) take cases from that queue, the cases whose page is already stored first, and search their company names (each lane rests 4 s after its own search; the pool
 * rotates the workers, so every worker is asked rarely). A name being searched by one lane is awaited, not searched again, by another. A lane that fails drops out (the next
 * ones keep going slower, never harder), the court lane waits when `PARTY_MAX_AHEAD` fetched pages are waiting for names, and the job ends when the queue is empty and the
 * court lane is done. Paused at once (the work done is in the database, so «continue» is simply «start again»: a case looked at is not looked at again), and it stops by itself after five
 * failures in a row (a site that is down is not asked a hundred more times).
 */

export type CaseRef = { caseNumber: string; court: 'economic' | 'civil' | 'administrative' | 'criminal'; /** the court's page is already in the database: it goes straight to the orginfo lanes, the court lane never touches it */ stored?: boolean }

export type DetailResult = { kind: 'found'; parties: PartyInput[]; fromStore: boolean } | { kind: 'absent' } | { kind: 'error'; message: string }
export type LookupResult = { match: NameMatch; cached: boolean } | { error: string }

export interface PartyJobDeps {
  /** the cases of this scope, the first to do first (distinct) */
  list: (scope: PartiesJobState['scope']) => Promise<CaseRef[]>
  /** is this case still to do (never looked at, or its retry time has come) */
  due: (caseNumber: string) => boolean
  detail: (c: CaseRef, signal: AbortSignal) => Promise<DetailResult>
  /** the STIR of a scraped company of ours with this name, or null */
  known: (name: string) => string | null
  lookup: (name: string, signal: AbortSignal) => Promise<LookupResult>
  save: (c: CaseRef, parties: ResolvedParty[], state: 'done' | 'absent' | 'error', note: string) => void
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  now?: () => number
  /** how many orginfo lanes to run (read at each start); 1 when not given */
  lanes?: () => number
}

const MAX_FAILS_IN_ROW = 5
const ETA_WINDOW_MS = 120_000

const rest = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })

const foldOf = (name: string): string => distinctiveName(name) || name.toLowerCase().slice(0, 100)

/**
 * A party settled WITHOUT a request, or null when a request is needed: the court gave its STIR, a person (never searched), a company of ours with this name,
 * and (when `cached` is given) a name that was asked before. The job uses the same rule for each party, so the free pass after a download and the job agree.
 */
export function resolveFree(p: PartyInput, idx: number, deps: { known: (name: string) => string | null; cached?: (name: string) => NameMatch | null }): ResolvedParty | null {
  const kind = classifyParty(p.name)
  const base: ResolvedParty = { ...p, idx, fold: foldOf(p.name), kind, tinSrc: '', conf: '', orgName: '' }
  if (p.tin) return { ...base, tinSrc: 'case', conf: 'given' }
  if (kind === 'person') return base
  const mine = deps.known(p.name)
  if (mine) return { ...base, tin: mine, tinSrc: 'known', conf: 'known' }
  const m = deps.cached?.(p.name)
  if (!m) return null
  if (m.kind === 'found') return { ...base, tin: m.tin, tinSrc: 'orginfo', conf: m.conf, orgName: m.orgName }
  return { ...base, conf: m.kind === 'ambiguous' ? 'ambiguous' : 'none' }
}

/** a queue the lanes take from; `take` ends with null when it is closed and empty, or when the run is paused */
function createQueue<T>() {
  const items: T[] = []
  const takers: Array<(v: T | null) => void> = []
  const wakers: Array<() => void> = []
  let closed = false
  const poke = () => {
    for (const w of wakers.splice(0)) w()
  }
  return {
    push(v: T): void {
      const t = takers.shift()
      if (t) t(v)
      else items.push(v)
    },
    close(): void {
      closed = true
      for (const t of takers.splice(0)) t(null)
    },
    take(signal: AbortSignal): Promise<T | null> {
      if (signal.aborted) return Promise.resolve(null)
      if (items.length) return Promise.resolve(items.shift()!)
      if (closed) return Promise.resolve(null)
      return new Promise((resolve) => {
        const onAbort = () => {
          const i = takers.indexOf(taker)
          if (i >= 0) takers.splice(i, 1)
          resolve(null)
        }
        const taker = (v: T | null) => {
          signal.removeEventListener('abort', onAbort)
          resolve(v)
        }
        signal.addEventListener('abort', onAbort, { once: true })
        takers.push(taker)
      })
    },
    poke,
    /** resolves when `ok()` holds (checked again at every `poke`) or the run is paused */
    async until(ok: () => boolean, signal: AbortSignal): Promise<void> {
      while (!ok() && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const done = () => {
            signal.removeEventListener('abort', done)
            resolve()
          }
          signal.addEventListener('abort', done, { once: true })
          wakers.push(done)
        })
      }
    },
  }
}

/** a case on the conveyor: its page is read (`d`) by the court lane, or still to be read from the database by the lane that takes it */
interface Work {
  ref: CaseRef
  d: Extract<DetailResult, { kind: 'found' }> | null
}

export function createPartyJob(deps: PartyJobDeps) {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? rest
  let st: PartiesJobState = { ...IDLE_PARTIES_STATE }
  let ctl: AbortController | null = null
  let running: Promise<void> | null = null
  /** when each case was finished by an orginfo lane, and when each court page was read (the last two minutes are kept): the speed the estimate is made from */
  let nameTicks: number[] = []
  let pageTicks: number[] = []
  let fetchLeft = 0 // court pages still to read
  const tick = (list: number[]): void => {
    list.push(now())
    if (list.length > 3000) list.splice(0, list.length - 3000)
  }
  /** things per second over the last two minutes (0 while fewer than five were done: not enough to say) */
  const speed = (list: number[]): number => {
    const t = now()
    const recent = list.filter((x) => t - x <= ETA_WINDOW_MS)
    if (recent.length < 5) return 0
    return recent.length / (Math.max(10_000, t - Math.max(st.startedAt, t - ETA_WINDOW_MS)) / 1000)
  }
  /**
   * Seconds left at the CURRENT speed. Two things take time and run together: every remaining case goes through an orginfo lane (the speed those finish at), and every page
   * that is still to be read goes through the court lane (its own speed); the run lasts as long as the slower one. The speed is measured, never assumed: a fixed seconds-per-case
   * figure was 2× out in the field because the cases differ (settled from the database, one name, several names, a page to read first).
   */
  function etaOf(): number {
    const left = st.total - st.done
    if (st.phase !== 'running' || left <= 0) return 0
    const n = speed(nameTicks)
    if (n <= 0) return 0
    const p = speed(pageTicks)
    return Math.round(Math.max(left / n, fetchLeft > 0 && p > 0 ? fetchLeft / p : 0))
  }

  async function run(scope: PartiesJobState['scope'], c: AbortController, laneCount: number): Promise<void> {
    /** the names being searched right now: another lane that needs the same name waits for that answer instead of searching it again */
    const inflight = new Map<string, Promise<LookupResult>>()
    const lookupOnce = async (name: string): Promise<LookupResult> => {
      const key = foldOf(name)
      const p = inflight.get(key)
      if (p) {
        const r = await Promise.race([p, paused])
        return 'error' in r ? r : { ...r, cached: true }
      }
      const q = deps.lookup(name, c.signal).finally(() => inflight.delete(key))
      inflight.set(key, q)
      return q
    }
    /** a pause does not wait for a request that is still out: the lane lets go of it at once (its answer, if it comes, is cached by the lookup itself) */
    const paused = new Promise<LookupResult>((resolve) => {
      if (c.signal.aborted) resolve({ error: 'toxtatildi' })
      else c.signal.addEventListener('abort', () => resolve({ error: 'toxtatildi' }), { once: true })
    })
    async function resolveParty(p: PartyInput, idx: number): Promise<{ party: ResolvedParty; paced: boolean } | { error: string }> {
      const kind = classifyParty(p.name)
      const base: ResolvedParty = { ...p, idx, fold: foldOf(p.name), kind, tinSrc: '', conf: '', orgName: '' }
      const free = resolveFree(p, idx, { known: deps.known })
      if (free) return { party: free, paced: false }
      const r = await Promise.race([lookupOnce(p.name), paused])
      if ('error' in r) return { error: r.error }
      const m = r.match
      if (m.kind === 'found') return { party: { ...base, tin: m.tin, tinSrc: 'orginfo', conf: m.conf, orgName: m.orgName }, paced: !r.cached }
      return { party: { ...base, conf: m.kind === 'ambiguous' ? 'ambiguous' : 'none' }, paced: !r.cached }
    }

    const queue = createQueue<Work>()
    let ahead = 0 // fetched pages waiting in the queue for their names
    let active = laneCount // the orginfo lanes still working: lane i works while i < active
    let courtRow = 0
    let nameRow = 0
    const stopWith = (note: string) => {
      st.phase = 'error'
      st.note = note
      c.abort()
    }
    try {
      const all = await deps.list(scope)
      const todo = all.filter((x) => deps.due(x.caseNumber))
      st.total = todo.length
      if (!todo.length) {
        st.note = scope === 'recheck' ? 'Qayta tekshiriladigan ish qolmadi' : scope === 'downloaded' ? 'Yuklangan qarorlarning hammasi allaqachon koʻrib chiqilgan' : 'Hamma qarorlar allaqachon koʻrib chiqilgan'
        return
      }
      st.lanes = active
      const toFetch: CaseRef[] = []
      for (const r of todo) {
        if (r.stored === true) queue.push({ ref: r, d: null })
        else toFetch.push(r)
      }
      fetchLeft = toFetch.length

      /** the court lane: pages that are not stored yet, one request at the court's pace; each page goes to the queue for the orginfo lanes */
      const courtLane = async (): Promise<void> => {
        try {
          for (const ref of toFetch) {
            if (c.signal.aborted) return
            await queue.until(() => ahead < PARTY_MAX_AHEAD, c.signal)
            if (c.signal.aborted) return
            const d = await deps.detail(ref, c.signal)
            if (c.signal.aborted) return
            fetchLeft--
            tick(pageTicks)
            if (d.kind === 'error') {
              st.failed++
              st.done++
              deps.save(ref, [], 'error', d.message)
              if (++courtRow >= MAX_FAILS_IN_ROW) return stopWith(`Ketma-ket ${MAX_FAILS_IN_ROW} ta xato: ${d.message}. Sayt javob bermayapti: birozdan keyin qayta boshlang`)
              await sleep(PARTY_CASE_GAP_MS, c.signal)
              continue
            }
            courtRow = 0
            if (d.kind === 'absent') {
              st.absent++
              st.done++
              deps.save(ref, [], 'absent', 'sudda bu ish sahifasi yoʻq')
              await sleep(PARTY_CASE_GAP_MS, c.signal)
              continue
            }
            ahead++
            queue.push({ ref, d })
            if (!d.fromStore) await sleep(PARTY_CASE_GAP_MS, c.signal)
          }
        } finally {
          queue.close() // nothing more will arrive: the orginfo lanes finish what is queued and end
        }
      }

      /** an orginfo lane: takes the next case (its page read already, or read now from the database) and settles every party */
      const nameLane = async (lane: number): Promise<void> => {
        while (!c.signal.aborted && lane < active) {
          const w = await queue.take(c.signal)
          if (!w) return
          if (w.d) {
            ahead--
            queue.poke()
          }
          const ref = w.ref
          let d = w.d
          if (!d) {
            const r = await deps.detail(ref, c.signal)
            if (c.signal.aborted) return
            if (r.kind === 'absent') {
              st.absent++
              st.done++
              tick(nameTicks)
              deps.save(ref, [], 'absent', 'sudda bu ish sahifasi yoʻq')
              continue
            }
            if (r.kind === 'error') {
              st.failed++
              st.done++
              tick(nameTicks)
              deps.save(ref, [], 'error', r.message)
              if (++nameRow >= MAX_FAILS_IN_ROW) return stopWith(`Ketma-ket ${MAX_FAILS_IN_ROW} ta xato: ${r.message}. Birozdan keyin qayta boshlang`)
              continue
            }
            d = r
          }
          const parties: ResolvedParty[] = []
          let failure = ''
          const counts = { n: 0, withTin: 0, unconfirmed: 0 }
          for (const [i, p] of d.parties.entries()) {
            if (c.signal.aborted) return
            const r = await resolveParty(p, i)
            if ('error' in r) {
              failure = r.error
              break
            }
            if (r.paced) await sleep(PARTY_ORGINFO_GAP_MS, c.signal)
            parties.push(r.party)
            counts.n++
            if (r.party.tin) counts.withTin++
            else if (r.party.kind !== 'person' && (r.party.conf === 'ambiguous' || r.party.conf === 'none')) counts.unconfirmed++
          }
          if (c.signal.aborted) return
          if (failure) {
            // orginfo failed: the case is NOT marked done (it would never be looked at again); it is tried again later
            st.failed++
            st.done++
            tick(nameTicks)
            deps.save(ref, [], 'error', `orginfo: ${failure}`)
            if (++nameRow >= MAX_FAILS_IN_ROW) return stopWith(`Ketma-ket ${MAX_FAILS_IN_ROW} ta xato: orginfo: ${failure}. Birozdan keyin qayta boshlang`)
            // a failing site is asked more gently, never harder: from the second failure in a row the last lane drops out
            if (nameRow >= 2 && active > 1) {
              active--
              st.lanes = active
              st.note = `orginfo xato berdi: yoʻllar ${active} taga kamaytirildi`
            }
            continue
          }
          nameRow = 0
          deps.save(ref, parties, 'done', '')
          st.found++
          st.done++
          tick(nameTicks)
          st.parties += counts.n
          st.withTin += counts.withTin
          st.unconfirmed += counts.unconfirmed
        }
      }

      await Promise.all([courtLane(), ...Array.from({ length: laneCount }, (_, i) => nameLane(i))])
    } catch (e) {
      st.phase = 'error'
      st.note = e instanceof Error ? e.message : 'Tomonlarni aniqlab boʻlmadi'
      c.abort()
    } finally {
      queue.close()
      st.lanes = 0
      if (c.signal.aborted && st.phase === 'running') st.phase = 'stopped'
      else if (st.phase === 'running') st.phase = 'done'
      st.finishedAt = now()
      ctl = null
      running = null
    }
  }

  return {
    state: (): PartiesJobState => ({ ...st, etaSec: etaOf() }),
    isRunning: (): boolean => st.phase === 'running',
    start(scope: PartiesJobState['scope']): { ok: true } | { ok: false; error: string } {
      if (st.phase === 'running') return { ok: false, error: 'Tomonlarni aniqlash allaqachon ketmoqda' }
      const c = new AbortController()
      ctl = c
      st = { ...IDLE_PARTIES_STATE, phase: 'running', scope, startedAt: now() }
      nameTicks = []
      pageTicks = []
      fetchLeft = 0
      running = run(scope, c, clampLanes(deps.lanes?.() ?? 1))
      return { ok: true }
    },
    /** pause: at once; what was done is in the database, so starting again goes on from the next case */
    stop: (): void => {
      if (st.phase === 'running') ctl?.abort()
    },
    clear: (): void => {
      if (st.phase !== 'running') st = { ...IDLE_PARTIES_STATE }
    },
    settled: (): Promise<void> => running ?? Promise.resolve(),
  }
}
