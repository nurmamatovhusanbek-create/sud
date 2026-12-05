import 'server-only'
import crypto from 'node:crypto'
import { readLink, saveLink, normalizeBotUrl, type LinkConfig } from './bot-link-config'
import { backupBusy, backupState } from './backup'
import { backupNow, type BackupNow } from './auto-backup'
import { billJobRunning, jobDone, startJob } from './bill-cases'
import { clearCourtCaseCache, searchCourtCasesDetailed } from './court-case'
import { ManualDownloadRequired } from './public-orders/order-pdf'
import { loadOrderPdf } from './public-orders/pdf-load'
import { readPdf } from './public-orders/pdf-store'
import { orderByPdfId } from './public-orders/store'
import { isOrderFileId } from '@/core/public-orders'
import { scheduleBrief, type ScheduleBrief } from '@/core/orders-schedule'
import { schedule, scheduleConfig } from './public-orders/download-schedule-real'
import type { CourtType } from './court-case-types'
import { retireCaseSnapshots } from './snapshot-store'
import { jobsBrief, parseCommand, realDeps as realRemoteDeps, runRemoteCommand, type JobsBrief, type RemoteCommand } from './remote-control'
import { readTelegram } from './telegram-config'
import { watchRunning } from './watch'
import { addTelegramWatch, removeTelegramWatch, seedTelegramWatchOnce, telegramBrief } from './telegram-watch'
import { logger } from '@/infra/logger'

/**
 * THE LINK WITH THE BOT («Bot bilan ulanish»). The app (this computer) is the scraper and the writer; the bot on Render only reads the Telegram backup.
 * Two things the link adds, both OUTBOUND from this computer (no open port, nothing listens):
 *
 *  1. After every successful backup the app tells the bot («/link/synced»), so the bot reads the new manifest at once instead of at its next look.
 *  2. Every minute the app asks the bot «anything for me?» («/link/pull»). A person's `/refresh STIR` in Telegram waits there; the app reads that
 *     company's court lists again (and re-asks its open cases), takes a backup right away (`backupNow`, no 15-minute gap) and reports back, and the bot
 *     tells the person once it has read the backup. A «Yuklash» pressed under an order that was found but never downloaded is the same kind of job: the app
 *     downloads that one PDF (through the same loader as the Qarorlar page: one captcha at a time, and the pause after a refusal), backs up, and the bot
 *     sends the file. When the site wants a person, the job fails with the way to hand the file over (HAR) and nothing is retried.
 *
 * Opt-in: nothing is sent and nothing is asked until the setting is on (and a bot address is given). Each call is signed with a key derived from the bot
 * token (`HMAC-SHA256(token, "sud-link-v1")`, over time + path + body), so there is no new secret to keep. The bot's answer is never trusted beyond a
 * STIR of nine digits and a number.
 */

const log = logger('bot-link')

export const POLL_MS = 60_000
const LIST_GAP_MS = 2_500
const COURTS: readonly CourtType[] = ['economic', 'civil', 'administrative']

export { normalizeBotUrl, readLink, saveLink, type LinkConfig } from './bot-link-config'

// ---- the signature (the bot checks the same) ------------------------------------------------------------------------------------------------

export const linkKey = (token: string): Buffer => crypto.createHmac('sha256', token).update('sud-link-v1').digest()

/** hex of HMAC(key, "<ts>\n<path>\n" + body) */
export const signLink = (token: string, ts: number, path: string, body: string): string =>
  crypto.createHmac('sha256', linkKey(token)).update(`${ts}\n${path}\n`).update(body).digest('hex')

// ---- what happens on a tick ------------------------------------------------------------------------------------------------------------------

export interface Reply {
  ok: boolean
  jobs?: unknown
  error?: string
}

export interface Finished {
  /** told to the bot at once, with no backup to wait for (a job that changed no data: the Telegram list) */
  instant?: boolean
  id: number
  ok: boolean
  note: string
  /** when the company was read: a backup STARTED after this holds it */
  at: number
}

export interface BackupView {
  busy: boolean
  /** a backup (not a restore) ended well: when it started and its id */
  doneStartedAt: number
  doneId: string
}

export interface LinkDeps {
  now: () => number
  config: () => LinkConfig
  hasToken: () => boolean
  post: (path: '/link/pull' | '/link/synced', body: unknown) => Promise<Reply>
  /** read one company's court lists again and re-ask its open cases */
  refresh: (tin: string) => Promise<{ ok: boolean; note: string }>
  /** download one order's PDF (a found order that was never downloaded) */
  downloadOrder: (pdfId: string) => Promise<{ ok: boolean; note: string }>
  /** put a company on (`on`) or take it off the «Telegram orqali kuzatilayotgan» list: starts NOTHING */
  watchCompany: (tin: string, on: boolean, name: string, by: Asker[]) => Promise<{ ok: boolean; note: string }>
  /** the bills job or Kuzatuv is running: wait for them */
  working: () => boolean
  backup: () => BackupView
  backupNow: () => BackupNow
  /** what the app tells the bot about itself in every «anything for me?» (the download schedule); absent = nothing */
  appStatus?: () => Promise<{ schedule: ScheduleBrief; telegram?: Array<{ tin: string; by: number[] }>; jobs?: JobsBrief } | null> | { schedule: ScheduleBrief; telegram?: Array<{ tin: string; by: number[] }>; jobs?: JobsBrief } | null
  /** run one remote command from the bot's admin (only when the owner switched «Masofaviy boshqaruv» on) */
  command?: (c: RemoteCommand) => Promise<{ ok: boolean; note: string }>
}

export interface LinkStatus {
  enabled: boolean
  url: string
  /** the owner allows the bot's admin to control the long jobs from his phone */
  remote: boolean
  hasBot: boolean
  /** epoch ms of the last answer from the bot to «anything for me?» (0 = none yet since the start) */
  lastPullAt: number
  lastPingAt: number
  lastError: string | null
  queued: number
  running: string | null
}

interface Slot {
  /** ids of the commands already run (the bot hands each out once; this is a second guard) */
  seenCommands: Set<number>
  todo: LinkJob[]
  running: string | null
  awaiting: Finished[]
  ticking: boolean
  lastPingedId: string
  lastPullAt: number
  lastPingAt: number
  lastError: string | null
  timer?: ReturnType<typeof setInterval>
}
const g = globalThis as unknown as { __sudBotLink?: Slot }
const slot = (): Slot => (g.__sudBotLink ??= { seenCommands: new Set(), todo: [], running: null, awaiting: [], ticking: false, lastPingedId: '', lastPullAt: 0, lastPingAt: 0, lastError: null })
/** tests start from nothing */
export const forgetLink = (): void => {
  const s = g.__sudBotLink
  if (s?.timer) clearInterval(s.timer)
  g.__sudBotLink = undefined
}

const TIN = /^\d{9}$/

/** who asked, as the bot knows them */
export type Asker = { id: number; name: string }

/** a job the bot asks for: refresh a company (`tin`), download one order's PDF (`pdfId`), or put a company on (`watch: true`) or take it off (`watch: false`) the «Telegram orqali kuzatilayotgan» list */
export type LinkJob = { id: number; tin: string } | { id: number; pdfId: string } | { id: number; tin: string; watch: boolean; name: string; by: Asker[] } | { id: number; command: RemoteCommand }

const labelOf = (j: LinkJob): string => ('command' in j ? `cmd:${j.command.kind}` : 'pdfId' in j ? j.pdfId : 'watch' in j ? `w:${j.tin}` : j.tin)

/** the jobs in the bot's answer, checked: a whole number id and a STIR of nine digits, or an order file id of the shapes the app writes; anything else is dropped */
export function parseJobs(v: unknown): LinkJob[] {
  if (!Array.isArray(v)) return []
  const out: LinkJob[] = []
  for (const j of v.slice(0, 50)) {
    const o = j as { id?: unknown; tin?: unknown; kind?: unknown; pdfId?: unknown; on?: unknown; name?: unknown; by?: unknown; command?: unknown; scope?: unknown }
    if (typeof o?.id !== 'number' || !Number.isSafeInteger(o.id) || o.id <= 0) continue
    if (o.kind === 'command') {
      const c = parseCommand(o.command, o.scope)
      if (c) out.push({ id: o.id, command: c })
    } else if (o.kind === 'watch') {
      if (typeof o.tin === 'string' && TIN.test(o.tin) && typeof o.on === 'boolean') {
        const by = (Array.isArray(o.by) ? o.by : []).filter((b): b is Asker => !!b && Number.isSafeInteger((b as Asker).id) && (b as Asker).id > 0).slice(0, 50).map((b) => ({ id: b.id, name: String(b.name ?? '').slice(0, 40) }))
        out.push({ id: o.id, tin: o.tin, watch: o.on, name: typeof o.name === 'string' ? o.name.slice(0, 200) : '', by })
      }
    } else if (o.kind === 'order') {
      if (typeof o.pdfId === 'string' && isOrderFileId(o.pdfId)) out.push({ id: o.id, pdfId: o.pdfId.toLowerCase() })
    } else if (typeof o.tin === 'string' && TIN.test(o.tin)) out.push({ id: o.id, tin: o.tin })
  }
  return out
}

const NO_BACKUP = 'Avtomatik zaxira yoqilmagan: yangilash zaxiraga yozilmadi (Sozlamalar › Telegram › Avtomatik zaxira)'

async function ping(d: LinkDeps, s: Slot, done: Finished[]): Promise<boolean> {
  const r = await d.post('/link/synced', { done: done.map((f) => ({ id: f.id, ok: f.ok, note: f.note })) })
  if (r.ok) {
    s.lastPingAt = d.now()
    return true
  }
  s.lastError = r.error ?? 'Bot javob bermadi'
  return false
}

/** One look. Never throws; one at a time. */
export async function linkTick(d: LinkDeps): Promise<void> {
  const s = slot()
  if (s.ticking) return
  const cfg = d.config()
  if (!cfg.enabled || !cfg.url || !d.hasToken()) return
  s.ticking = true
  try {
    // 1. anything for me? (this is also how the bot knows the app is on)
    const commands: Array<Promise<void>> = []
    const r = await d.post('/link/pull', { app: (await d.appStatus?.()) ?? undefined })
    if (r.ok) {
      s.lastPullAt = d.now()
      s.lastError = null
      for (const j of parseJobs(r.jobs)) {
        if ('command' in j) {
          // a control command is quick and is NOT queued behind a long refresh: it runs now, only when the owner allowed remote control, and is answered at once (no backup to wait for)
          if (s.seenCommands.has(j.id)) continue
          s.seenCommands.add(j.id)
          if (s.seenCommands.size > 200) s.seenCommands.delete(s.seenCommands.values().next().value as number)
          const run = cfg.remote && d.command ? d.command(j.command) : Promise.resolve({ ok: false, note: 'Masofaviy boshqaruv ilovada oʻchirilgan (Sozlamalar › Telegram › Bot bilan ulanish › Masofaviy boshqaruv)' })
          commands.push(
            run
              .catch((e) => ({ ok: false, note: e instanceof Error ? e.message.slice(0, 200) : 'xato' }))
              .then((res) => void s.awaiting.push({ id: j.id, ok: res.ok, note: res.note, at: d.now(), instant: true })),
          )
          continue
        }
        if (!s.todo.some((t) => t.id === j.id) && s.running !== labelOf(j)) s.todo.push(j)
      }
    } else {
      s.lastError = r.error ?? 'Bot javob bermadi'
    }

    // the commands finish in moments (they start or stop a job): their answers go back in THIS look, so the phone sees the result at once (a slow one is not waited for past 20 s)
    if (commands.length) await Promise.race([Promise.all(commands), new Promise<void>((res) => setTimeout(res, 20_000).unref?.())])

    // 2. one company at a time, and not while the bills job or Kuzatuv is using the sites
    if (!s.running && s.todo.length && !d.working()) {
      const job = s.todo.shift()!
      s.running = labelOf(job)
      if ('command' in job) return // (commands never reach the queue)
      void ('watch' in job ? d.watchCompany(job.tin, job.watch, job.name, job.by) : 'tin' in job ? d.refresh(job.tin) : d.downloadOrder(job.pdfId))
        .catch((e) => ({ ok: false, note: e instanceof Error ? e.message.slice(0, 200) : 'xato' }))
        .then((res) => {
          s.awaiting.push({ id: job.id, ok: res.ok, note: res.note, at: d.now(), instant: 'watch' in job })
        })
        .finally(() => {
          s.running = null
        })
    }

    // 3. what the bot should hear: a failed run needs no backup; a good one needs a backup that STARTED after it
    const failed = s.awaiting.filter((f) => !f.ok || f.instant)
    if (failed.length && (await ping(d, s, failed))) s.awaiting = s.awaiting.filter((f) => f.ok && !f.instant)
    const bk = d.backup()
    if (bk.busy) return
    const covered = s.awaiting.filter((f) => bk.doneStartedAt > 0 && bk.doneStartedAt >= f.at)
    const fresh = bk.doneId !== '' && bk.doneId !== s.lastPingedId
    if (covered.length || fresh) {
      if (await ping(d, s, covered)) {
        s.lastPingedId = bk.doneId
        s.awaiting = s.awaiting.filter((f) => !covered.includes(f))
      }
      return
    }
    if (s.awaiting.length) {
      const now = d.backupNow()
      if (now === 'unchanged') {
        // nothing new since the last automatic backup: what the channel holds is already the whole database
        if (await ping(d, s, s.awaiting)) s.awaiting = []
      } else if (now === 'unavailable') {
        const all = s.awaiting.map((f) => ({ ...f, ok: false, note: NO_BACKUP }))
        if (await ping(d, s, all)) s.awaiting = []
      }
    }
  } catch (e) {
    s.lastError = e instanceof Error ? e.message.slice(0, 200) : String(e)
  } finally {
    s.ticking = false
  }
}

// ---- the real thing ---------------------------------------------------------------------------------------------------------------------------

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function refreshCompany(tin: string): Promise<{ ok: boolean; note: string }> {
  console.log(`[bot-link] telefondan soʻrov: ${tin} kompaniyasi yangilanmoqda (3 sud roʻyxati)`)
  const errors: string[] = []
  let read = 0
  for (const court of COURTS) {
    try {
      clearCourtCaseCache(tin) // a fresh read, never the ten-minute memory
      const res = await searchCourtCasesDetailed(court, 'tin', tin)
      if (res.incomplete) errors.push(`${court}: roʻyxat toʻliq emas`)
      else read++
    } catch (e) {
      errors.push(`${court}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 150))
    }
    await sleep(LIST_GAP_MS)
  }
  if (read === 0) return { ok: false, note: errors[0] ?? 'Sud roʻyxatlari oʻqilmadi' }
  // the open cases found earlier are asked again (an appeal or a new date the list row does not show); best effort
  try {
    if (!billJobRunning()) {
      startJob(tin, { refresh: 'open' })
      await jobDone()
    }
  } catch (e) {
    log.warn('refresh of open cases failed', { tin, error: e instanceof Error ? e.message : String(e) })
  }
  try {
    retireCaseSnapshots(tin)
  } catch {
    /* the copies expire after a day */
  }
  return { ok: true, note: read < COURTS.length ? `${read}/${COURTS.length} sud oʻqildi` : '' }
}

/**
 * The bot's admin approved «Kuzatuvga olish» (or took a company off): the company goes on (`on`) or off the «Telegram orqali kuzatilayotgan» list (`lib/telegram-watch`). THAT IS ALL: nothing is
 * scraped, no court list is read, no Kuzatuv or backup is started: the person opens the company in the app and starts the workflows as for any other company. Taking it off removes it from the
 * list only; whatever the app scraped for it stays. The result is told to the bot at once (`instant`): there is no backup to wait for.
 */
export async function watchCompany(tin: string, on: boolean, name: string, by: Asker[]): Promise<{ ok: boolean; note: string }> {
  try {
    if (on) {
      if (!addTelegramWatch({ tin, name, by })) return { ok: false, note: 'Roʻyxat toʻla yoki STIR notoʻgʻri' }
      console.log(`[bot-link] telefondan soʻrov: ${tin} «Telegram orqali kuzatilayotgan» roʻyxatiga qoʻshildi (hech narsa oʻzi boshlanmaydi)`)
    } else {
      removeTelegramWatch(tin)
      console.log(`[bot-link] telefondan soʻrov: ${tin} «Telegram orqali kuzatilayotgan» roʻyxatidan olindi`)
    }
    return { ok: true, note: '' }
  } catch (e) {
    return { ok: false, note: e instanceof Error ? e.message.slice(0, 200) : 'xato' }
  }
}

const MANUAL_NOTE = 'Sayt qarorni faqat odam tasdiqlagandan keyin beradi. Kompyuterda: brauzerda qarorni oching, HAR faylni Qarorlar › «HAR fayldan yuklash» orqali yuklang: bot faylni oʻzi yuboradi.'

/** One order's PDF for the phone: only an order the app KNOWS (its record is in the store), once, through the shared loader; a refusal is reported with the way out, never retried. */
export async function downloadOrder(pdfId: string, load: (id: string) => Promise<{ saved: boolean; saveError?: string }> = loadOrderPdf): Promise<{ ok: boolean; note: string }> {
  const id = pdfId.toLowerCase()
  if (!(await orderByPdfId(id))) return { ok: false, note: 'Bu qaror ilovada topilmadi: avval ishni ilovada tekshiring.' }
  if (await readPdf(id)) return { ok: true, note: '' } // already on disk: only the backup is left
  try {
    const r = await load(id)
    return r.saved ? { ok: true, note: '' } : { ok: false, note: `PDF diskka saqlanmadi: ${r.saveError ?? ''}`.slice(0, 200) }
  } catch (e) {
    if (e instanceof ManualDownloadRequired) return { ok: false, note: MANUAL_NOTE }
    return { ok: false, note: e instanceof Error ? e.message.slice(0, 200) : 'Qarorni yuklab boʻlmadi' }
  }
}

async function realPost(path: '/link/pull' | '/link/synced', body: unknown): Promise<Reply> {
  const cfg = readLink()
  const tg = readTelegram()
  if (!cfg.url || !tg) return { ok: false, error: 'Bot manzili yoki tokeni yoʻq' }
  const text = JSON.stringify(body)
  const ts = Math.floor(Date.now() / 1000)
  try {
    const res = await fetch(`${cfg.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sud-ts': String(ts), 'x-sud-sig': signLink(tg.token, ts, path, text) },
      body: text,
      signal: AbortSignal.timeout(20_000), // a sleeping free-plan bot wakes within ~a minute
      cache: 'no-store',
    })
    const j = (await res.json().catch(() => null)) as { ok?: unknown; jobs?: unknown; error?: unknown } | null
    if (res.status === 401) return { ok: false, error: 'Bot imzoni qabul qilmadi: bot tokeni ikkala joyda bir xilmi?' }
    if (!res.ok || j?.ok !== true) return { ok: false, error: typeof j?.error === 'string' ? j.error.slice(0, 200) : `Bot javobi: HTTP ${res.status}` }
    return { ok: true, jobs: j.jobs }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? (e.name === 'TimeoutError' ? 'Bot javob bermadi (vaqt tugadi)' : e.message.slice(0, 200)) : 'Botga ulanib boʻlmadi' }
  }
}

const REAL: LinkDeps = {
  now: Date.now,
  config: readLink,
  hasToken: () => readTelegram() !== null,
  post: realPost,
  refresh: refreshCompany,
  downloadOrder,
  watchCompany,
  working: () => billJobRunning() || watchRunning(),
  backup: () => {
    const b = backupState()
    const ok = b.kind === 'backup' && b.phase === 'done' && !!b.result
    return { busy: backupBusy(), doneStartedAt: ok ? b.startedAt : 0, doneId: ok ? b.result!.id : '' }
  },
  backupNow: () => backupNow(),
  appStatus: async () => ({ schedule: scheduleBrief(scheduleConfig(), schedule().state()), telegram: (seedTelegramWatchOnce(), telegramBrief()), jobs: await jobsBrief(readLink().remote) }),
  command: async (c) => runRemoteCommand(c, await realRemoteDeps()),
}

export function linkStatus(): LinkStatus {
  const s = slot()
  const cfg = readLink()
  return { enabled: cfg.enabled, url: cfg.url, remote: cfg.remote, hasBot: readTelegram() !== null, lastPullAt: s.lastPullAt, lastPingAt: s.lastPingAt, lastError: s.lastError, queued: s.todo.length + s.awaiting.length, running: s.running }
}

/** switch on (with the bot's address) or off */
/** «Masofaviy boshqaruv» on or off (the owner's switch; independent of the link itself) */
export function setRemote(on: boolean): void {
  saveLink({ ...readLink(), remote: on })
}

export function setLink(enabled: boolean, url?: string): { ok: true } | { ok: false; error: string } {
  if (!enabled) {
    saveLink({ ...readLink(), enabled: false })
    return { ok: true }
  }
  const u = normalizeBotUrl(url ?? readLink().url)
  if (!u) return { ok: false, error: 'Bot manzili https://… koʻrinishida boʻlishi kerak' }
  const s = slot()
  s.lastError = null
  saveLink({ ...readLink(), enabled: true, url: u })
  return { ok: true }
}

export function startBotLink(): void {
  const s = slot()
  if (s.timer) return
  s.timer = setInterval(() => void linkTick(REAL), POLL_MS)
  s.timer.unref?.()
}

/** a first look straight after switching on, so the status fills in without waiting a minute */
export const linkNow = (): Promise<void> => linkTick(REAL)

/**
 * Something the bot should hear NOW: a company was taken off the «Telegram orqali kuzatilayotgan» list in the app (the ✕ on its card). The list travels in every look, so one look straight
 * away (after the one in progress, which was written before the removal) tells the bot at once instead of at the next minute; the bot then drops it from its «Kuzatuvda» and tells the people
 * who asked. Never throws; does nothing while the link is off.
 */
export async function linkSoon(d: LinkDeps = REAL): Promise<void> {
  const s = slot()
  for (let i = 0; i < 40 && s.ticking; i++) await new Promise((r) => setTimeout(r, 250))
  await linkTick(d)
}
