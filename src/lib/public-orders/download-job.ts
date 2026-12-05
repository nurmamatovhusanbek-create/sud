import 'server-only'
import { isOrderFileId, type DownloadJobState as JobState, type DownloadProblem as Problem, type DownloadProblemKind as ProblemKind } from '@/core/public-orders'
import { TIME_UP_NOTE } from '@/core/orders-schedule'
import { READER_MISSED_RE } from '@/core/captcha-notes'
import type { OrderPdf } from './order-pdf'
import { ManualDownloadRequired, NotPdfError } from './order-pdf'

/**
 * «Barchasini yuklash» as a SERVER job. It used to be a loop inside the Qarorlar page: leave the page (another tab, a company card) and the loop was gone with
 * it. Now the page only starts it and watches: the job lives on `globalThis` (like the bills job), one at a time, and the page reads its state every couple of
 * seconds (`GET /api/public-orders/download-job`), so it survives any navigation and a closed tab (`/api/presence` counts it as busy, so Sud.bat does not stop under it).
 *
 * What it does with the orders that cannot be saved (the person asked: «just skip them, show what is wrong at the end»):
 *   - the site wants a person (`ManualDownloadRequired`): the order is listed with the way out (HAR / hand-over). The shared loader then rests for 30 minutes
 *     (every further try would burn captchas on a shut door), so the rest of the list is NOT tried now: it is counted as `deferred`, the job ends, and pressing the
 *     button again later continues with what is still not downloaded;
 *   - the site says the file is not in its storage (`StorageFileNotFoundException`): removed at once, NOT asked again (it never helps, and each try costs a captcha);
 *   - «Fayl PDF emas»: asked once more; if the second answer is not a PDF either, the order is REMOVED from the metadata (`purged-store`) and listed as removed;
 *   - any other failure (a timeout, a 5xx): listed with its reason and skipped;
 *   - the file arrived but could not be kept on disk: systematic, so the job stops and says why.
 * Pure orchestration over injected functions (`createDownloadJob`), tested without a network; the real one is `downloadJob()`.
 */

export type { DownloadJobState as JobState, DownloadProblem as Problem, DownloadProblemKind as ProblemKind } from '@/core/public-orders'

export interface JobDeps {
  /** `retryAuto`: reopen the loader's rest after a refusal (the job probes the next order instead of giving up on the whole list) */
  load: (pdfId: string, retryAuto: boolean) => Promise<OrderPdf>
  /** the order's case number and instance (for the report); unknown ids give empty strings */
  describe: (pdfId: string) => Promise<{ caseNumber: string; instance: string }>
  purge: (pdfId: string, caseNumber: string) => Promise<void>
  /** is the file on disk already? */
  has: (pdfId: string) => Promise<boolean>
  /** an order's file has just been saved (the parties of its case can be settled now); a failure here never stops the download */
  afterSaved?: (pdfId: string) => Promise<void>
  /** a run ended by itself (not stopped by the person): the next job may go on */
  afterRun?: () => void
  /** when the captcha readers' daily quota is back, if every reader is out of it (null: a reader can be asked): the job waits for it instead of burning orders */
  quotaBackAt?: () => number | null | Promise<number | null>
  /** how many orders may be downloaded at once (1 = one at a time); read before each order is started */
  lanes?: () => number
  /** wait this long (the job asks for short pieces so a stop is noticed); tests give it a fake clock */
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

const fresh = (): JobState => ({ phase: 'idle', total: 0, done: 0, ok: 0, removed: 0, deferred: 0, problems: [], current: '', note: '', resumeAt: 0, startedAt: 0, finishedAt: 0, log: [], activeAt: 0 })

/** a quota that is back later than this is not waited for (the daily quota is back at Pacific midnight: at most a day away) */
export const MAX_QUOTA_WAIT_MS = 26 * 60 * 60 * 1000
const QUOTA = /VLM kvotasi tugagan/
/** the site itself is down for a while (a gateway answers instead of the site): not about the order, and every try burns a solved captcha. A firewall block («Web Page Blocked», attack_ID) is NOT this: it has its own rest. */
const OUTAGE = /HTTP 50[234]\b|Bad Gateway|Service Unavailable|Gateway Time-?out/i
const BLOCKED = /Web Page Blocked|attack_ID|firewall|WAF/i
/** how long the job waits, one step per try, when the site is down (the second failure in a row starts it); after the last step it stops like any other repeated failure */
export const OUTAGE_STEPS_MS = [2, 5, 10, 15, 15, 15].map((m) => m * 60_000)
const hhmm = (t: number): string => new Date(t).toLocaleTimeString('uz', { hour: '2-digit', minute: '2-digit' })

export const MAX_JOB = 5000

/** the site refused this many orders in a row: it is not about one order, so the rest is left for later (every probe costs up to three captcha sessions) */
export const MAX_REFUSED_IN_A_ROW = 3
/** the same failure for this many orders in a row is not about the orders (a worker that is out of date, a captcha host that is down): the rest is left and the reason is said once */
export const MAX_SAME_FAILURE_IN_A_ROW = 3
/** reasons that are certain to be the same for every order (a used-up VLM quota, a worker that is out of date): the job stops at the FIRST one */
const SYSTEMIC = /VLM kvotasi tugagan|eski nusxa|VLM sozlanmagan/

/** the same failure however the routes are listed: each route's reason in its own piece, the pieces in a fixed order (the rotation reorders them every time) */
export const failureKey = (m: string): string => m.split(' · ').map((x) => x.trim()).sort().join(' · ')

export function createDownloadJob(deps: JobDeps) {
  const now = deps.now ?? Date.now
  let st: JobState = fresh()
  let stopFlag = false
  let running: Promise<void> | null = null
  /** an event of the run, kept (the last 60) so the page can tell WHY it waited or stopped after the person has looked away; also in the server log */
  const say = (text: string): void => {
    st.log.push({ at: now(), text })
    if (st.log.length > 60) st.log.splice(0, st.log.length - 60)
    console.log(`[orders-download] ${text}`)
  }
  const touch = (): void => void (st.activeAt = now())

  async function run(ids: string[], until: number): Promise<void> {
    let refusedInARow = 0
    let sameFailure = { message: '', n: 0 }
    const outage = { n: 0, step: 0 } // site-down failures in a row, and how many waits were spent on them
    // READ-AHEAD: with several lanes the next orders are already being downloaded while this one is looked at. Their results are taken IN ORDER, so everything below (the counts, the
    // refusal / outage / quota rules, the report) reads as it did with one lane. A wait or a retry throws the window away (what is in flight keeps going and lands on disk; its answer is not used).
    type Got = 'have' | OrderPdf
    const win = new Map<number, Promise<{ v: Got } | { e: unknown }>>()
    let oneLane = false // a firewall block was seen: the rest of this run goes one at a time
    const laneCap = (): number => (oneLane ? 1 : Math.max(1, Math.min(10, Math.floor(deps.lanes?.() ?? 1))))
    const fetchOne = async (id: string, probe: boolean): Promise<Got> => {
      if (await deps.has(id)) return 'have'
      try {
        return await deps.load(id, probe)
      } catch (e) {
        if (!(e instanceof NotPdfError) || e.what.missing) throw e // the site SAYS the file is not in its storage: a second try would only burn a captcha
        return await deps.load(id, probe) // «Fayl PDF emas» once more: a half answer is not a verdict
      }
    }
    const take = async (i: number): Promise<Got> => {
      // after a refusal the next order is a PROBE (the loader's rest is reopened): one order may be refused while the next is fine
      for (let j = i; j < Math.min(ids.length, i + laneCap()); j++) if (!win.has(j)) win.set(j, fetchOne(ids[j]!, refusedInARow > 0).then((v) => ({ v }), (e) => ({ e })))
      const out = await win.get(i)!
      win.delete(i)
      if ('e' in out) throw out.e
      return out.v
    }
    say(`Boshlandi: ${ids.length} ta qaror${until ? ' (vaqt chegarasi bilan)' : ''}${laneCap() > 1 ? ` · ${laneCap()} ta yoʻl bir vaqtda` : ''}`)
    for (let i = 0; i < ids.length; i++) {
      if (stopFlag) {
        st.phase = 'stopped'
        say('Toʻxtatildi (siz bosdingiz)')
        break
      }
      if (until && now() >= until) {
        st.phase = 'stopped'
        st.note = `${TIME_UP_NOTE}: ${ids.length - i} ta qaror keyingi yurishga qoldi`
        say(st.note)
        break
      }
      touch()
      if (i > 0 && i % 100 === 0) say(`${i}/${ids.length} koʻrib chiqildi · ${st.ok} ta yuklandi · ${st.problems.length} ta muammo`)
      const id = ids[i]!
      const d = await deps.describe(id)
      st.current = d.caseNumber ? `${d.caseNumber}${d.instance ? ` · ${d.instance}` : ''}` : id
      const bad = (kind: ProblemKind, message: string): void => void st.problems.push({ pdfId: id, caseNumber: d.caseNumber, instance: d.instance, kind, message })
      try {
        const got = await take(i)
        if (got === 'have') {
          st.done++
          continue
        }
        const r = got
        refusedInARow = 0
        sameFailure = { message: '', n: 0 }
        outage.n = 0
        outage.step = 0
        if (!r.saved) {
          st.note = `PDF olindi, lekin kompyuterga saqlanmadi: ${r.saveError || 'sababi nomaʼlum'}. Yuklash toʻxtatildi.`
          say(st.note)
          break
        }
        st.ok++
        await deps.afterSaved?.(id).catch(() => {})
      } catch (e) {
        if (e instanceof ManualDownloadRequired) {
          bad('manual', 'public.sud.uz bu qarorni qoʻlda yuklashni talab qildi: brauzerda oching va HAR faylini «HAR fayldan yuklash» orqali bering')
          refusedInARow++
          if (refusedInARow >= MAX_REFUSED_IN_A_ROW) {
            st.deferred = ids.length - i - 1 // refused again and again: the site is closed for now, the rest is for a later press
            st.done++
            say(`Sayt ketma-ket ${MAX_REFUSED_IN_A_ROW} ta qarorni rad etdi: qolgan ${st.deferred} ta urinib koʻrilmadi, taxminan 30 daqiqadan keyin qayta bosing`)
            break
          }
          // otherwise skip it and go on: the next order is a probe
          st.done++
          continue
        }
        if (e instanceof NotPdfError && e.what.document) {
          // the order EXISTS, the site just gives it as another kind of file (Word, an image): never removed, listed with what it is so the person can open it by hand
          bad('other', `${e.message}. Qaror mavjud, lekin PDF emas: public.sud.uz da oching`)
        } else if (e instanceof NotPdfError && e.what.kind === 'multipart') {
          // the answer was an envelope that could not be opened (usually cut off on the way): that says nothing about the ORDER, so it stays in the list for a later try
          bad('other', `${e.message}. Sayt javobi oxirigacha kelmadi yoki oʻqib boʻlmadi; qaror roʻyxatda qoldi, keyinroq qayta urinib koʻring`)
        } else if (e instanceof NotPdfError && e.what.missing) {
          // `StorageFileNotFoundException`: the record exists, the file does not (the site lost it); tried once, never retried
          await deps.purge(id, d.caseNumber).catch(() => {})
          st.removed++
          bad('missing', 'Saytning omborida fayl yoʻq (StorageFileNotFoundException): qaror maʼlumotlardan olib tashlandi')
        } else if (e instanceof NotPdfError) {
          // an error page, JSON or empty answer on both tries: nothing to keep. Removed, and the report says WHAT the site sent
          await deps.purge(id, d.caseNumber).catch(() => {})
          st.removed++
          bad('removed', `Sayt ikki urinishda ham PDF bermadi (${e.what.label}${e.what.preview ? `: «${e.what.preview}»` : ''}, ${e.size} bayt): qaror maʼlumotlardan olib tashlandi`)
        } else {
          const message = e instanceof Error ? e.message : 'yuklab boʻlmadi'
          // the captcha readers' DAILY quota is used up and the time it is back is known: this is not a failure of the order. A manual run WAITS for that time and goes on with
          // the same order (the person asked for all of them); a timed run that would end first stops and says when to go on (the schedule rests until then)
          const back = QUOTA.test(message) ? ((await deps.quotaBackAt?.()) ?? 0) : 0
          if (back > now() && back - now() <= MAX_QUOTA_WAIT_MS) {
            st.resumeAt = back
            if (until && back >= until) {
              st.deferred = ids.length - i
              st.note = `VLM kvotasi tugagan: ${hhmm(back)} da tiklanadi. Qolgan ${ids.length - i} ta qaror shundan keyin yuklanadi`
              say(st.note)
              break
            }
            st.note = `VLM kvotasi tugagan: ${hhmm(back)} da oʻzi davom etadi (${ids.length - i} ta qaror qoldi). Toʻxtatish uchun «Toʻxtatish» ni bosing`
            say(st.note)
            const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
            while (!stopFlag && now() < back + 5_000) {
              touch()
              await sleep(Math.min(5_000, Math.max(1, back + 5_000 - now())))
            }
            st.resumeAt = 0
            st.note = ''
            if (stopFlag) {
              st.phase = 'stopped'
              break
            }
            say('VLM kvotasi tiklandi: yuklash davom etmoqda')
            win.clear()
            i-- // the same order again, now that the quota is back
            continue
          }
          bad('other', message)
          say(`${d.caseNumber || id}: ${message.slice(0, 160)}`)
          // the firewall refused something while several went at once: the rest of the run goes one at a time (the pace the site has always seen)
          if (BLOCKED.test(message) && laneCap() > 1) {
            oneLane = true
            win.clear()
            say('Sayt xavfsizlik devori rad etdi: qolgani bittadan yuklanadi')
          }
          // the SITE is down (502 / 503 / 504): the second one in a row makes the job WAIT (2, 5, 10, 15 … minutes) and try the same order again, instead of burning a solved captcha on
          // every order and stopping after three; a timed run that would end first stops and tells the schedule when to go on. After the last wait it stops as before.
          if (OUTAGE.test(message) && !BLOCKED.test(message)) {
            outage.n++
            if (outage.n >= 2 && outage.step < OUTAGE_STEPS_MS.length) {
              const ms = OUTAGE_STEPS_MS[outage.step++]!
              const back = now() + ms
              st.problems.pop() // this order is tried again: it is not a problem yet
              if (until && back >= until) {
                st.resumeAt = back
                st.deferred = ids.length - i
                st.note = `Sayt vaqtincha ishlamayapti (HTTP 502/503/504): ${hhmm(back)} dan keyin davom etadi`
                say(st.note)
                break
              }
              st.resumeAt = back
              st.note = `Sayt vaqtincha ishlamayapti (HTTP 502/503/504): ${Math.round(ms / 60_000)} daqiqadan keyin (${hhmm(back)}) shu qarordan qayta uriniladi. Toʻxtatish uchun «Toʻxtatish» ni bosing`
              say(st.note)
              const sleep = deps.sleep ?? ((w: number) => new Promise<void>((r) => setTimeout(r, w)))
              while (!stopFlag && now() < back) {
                touch()
                await sleep(Math.min(5_000, Math.max(1, back - now())))
              }
              st.resumeAt = 0
              st.note = ''
              if (stopFlag) {
                st.phase = 'stopped'
                break
              }
              say('Sayt javob bera boshladimi: shu qarordan qayta urinilmoqda')
              win.clear()
              i-- // the same order again
              continue
            }
          } else {
            outage.n = 0
          }
          if (READER_MISSED_RE.test(message)) {
            // the local reader could not solve this order's captcha and every model is out: the order is saved as «to try later» (the report lists it; the schedule leaves it out for
            // a while) and the job goes on with the NEXT order, which may get a picture the reader can read. This is not the site's fault and not the same failure for every order.
            say(`${d.caseNumber || id}: mahalliy oʻqigich captchani yecha olmadi, keyingisiga oʻtildi`)
            st.done++
            continue
          }
          const key = failureKey(message)
          sameFailure = sameFailure.message === key ? { message: key, n: sameFailure.n + 1 } : { message: key, n: 1 }
          if (sameFailure.n >= MAX_SAME_FAILURE_IN_A_ROW || SYSTEMIC.test(message)) {
            st.deferred = ids.length - i - 1
            st.note = SYSTEMIC.test(message) ? `Qolganlari urinib koʻrilmadi: sabab hamma qarorlar uchun bir xil. ${message}` : `Ketma-ket ${sameFailure.n} ta qaror bir xil sabab bilan yuklanmadi, shuning uchun qolganlari urinib koʻrilmadi. Sabab: ${message}`
            st.done++
            say(st.note)
            break
          }
        }
      }
      st.done++
    }
    st.current = ''
    st.finishedAt = now()
    if (st.phase === 'running') st.phase = 'done'
    say(`${st.phase === 'done' ? 'Tugadi' : 'Toʻxtadi'}: ${st.ok} ta yuklandi, ${st.problems.length} ta muammo${st.deferred ? `, ${st.deferred} ta urinib koʻrilmadi` : ''}`)
    running = null
    if (st.phase === 'done') {
      try {
        deps.afterRun?.()
      } catch {
        /* the next job is not the download's business */
      }
    }
  }

  return {
    state: (): JobState => ({ ...st, problems: [...st.problems], log: [...st.log] }),
    isRunning: (): boolean => st.phase === 'running',
    /** `until`: a timed run (the schedule) ends before the next order once this time (ms) has passed */
    start(ids: string[], opts: { until?: number } = {}): { ok: true } | { ok: false; error: string } {
      if (st.phase === 'running') return { ok: false, error: 'Yuklash allaqachon ketmoqda' }
      const list = [...new Set(ids.filter((x) => typeof x === 'string' && isOrderFileId(x)).map((x) => x.toLowerCase()))]
      if (!list.length) return { ok: false, error: 'Yuklanadigan qaror yoʻq' }
      if (list.length > MAX_JOB) return { ok: false, error: `Bir martada ${MAX_JOB} tagacha qaror` }
      stopFlag = false
      st = { ...fresh(), phase: 'running', total: list.length, startedAt: now() }
      running = run(list, opts.until ?? 0).catch((e) => {
        st.note = `Kutilmagan xato: ${e instanceof Error ? e.message : String(e)}`
        say(st.note)
        st.phase = 'stopped'
        st.finishedAt = now()
        running = null
      })
      return { ok: true }
    },
    /** stop after the order in flight */
    stop(): void {
      if (st.phase === 'running') stopFlag = true
    },
    /** dismiss a finished report */
    clear(): void {
      if (st.phase !== 'running') st = fresh()
    },
    /** tests: wait for the running job */
    settled: (): Promise<void> => running ?? Promise.resolve(),
  }
}
