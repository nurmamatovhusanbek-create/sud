'use client'

/**
 * Settings — the prototypeʼs full settings VIEW (not a dialog): hero + the
 * three set-tabs. Yangilanishlar → live version/git info; Workerlar → the
 * workers.json registry with test / add / remove; Holat → success-rate arc
 * gauge, request-volume bars, per-worker cards with sparklines and the
 * per-worker request-history drawer. Auto-refresh toggle polls every 5s.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { thumbVars, useThumb } from '@/lib/use-thumb'
import { useLook } from '@/lib/look'
import {
  Activity,
  AlertTriangle,
  Check,
  Database,
  Download,
  FlaskConical,
  GitBranch,
  Library,
  Palette,
  Plus,
  ScanEye,
  Send,
  RefreshCw,
  Server,
  Shield,
  ShieldCheck,
  Trash2,
  X,
  Zap,
} from 'lucide-react'
import { recordTotals, spanTotals } from '@/lib/health-span'
import { Dial, HEALTH_ZONES, WORKER_ZONES, BarChart, Spark, SkRows, EmptyBlock } from '@/components/proto/primitives'
import { openProtoDrawer, DwSection } from '@/components/proto/drawer'
import { APP_VERSION } from '@/lib/version'
import { authHeaders, getTorStatus, privilegedHeaders } from '@/lib/api-client'
import { toast } from '@/lib/notify'
import { waitForUpdate, type VersionSnap } from '@/lib/update-wait'
import { OrdersTab } from '@/components/views/orders-settings'
import { SecurityTab } from '@/components/views/security-settings'
import { VlmTab } from '@/components/views/vlm-settings'
import { DbTab } from '@/components/views/db-settings'
import { TelegramTab } from '@/components/views/telegram-settings'
import { AppearanceTab } from '@/components/views/appearance-settings'

// ---- shared shapes --------------------------------------------------------------

interface RequestRecord {
  ts: number
  ok: boolean
  ms: number
  origin: string
}

interface WorkerHealth {
  workerUrl: string
  label: string
  totalRequests: number
  totalSuccesses: number
  totalFailures: number
  consecutiveFailures: number
  successRate: number
  lastResponseTimeMs: number | null
  status: 'alive' | 'dead'
  origins: string[]
  history: RequestRecord[]
  /** [start, width, ok, fail, summed ms] per hour / day, saved on the server across restarts */
  buckets?: [number, number, number, number, number][]
}

interface HealthData {
  workers: WorkerHealth[]
  summary: {
    totalRequests: number
    totalSuccesses: number
    totalFailures: number
    overallSuccessRate: number
    activeWorkers: number
    deadWorkers: number
    totalWorkers: number
  }
  fetchedAt: string
}

interface WorkerEntry {
  url: string
  addedAt: string | null
  lastTestedAt: string | null
  lastTestResult: 'ok' | 'fail' | null
  lastTestDetail?: string
  /** on a Cloudflare account the operator named (false = it can read and forge every request sent through it) */
  trusted?: boolean
}

interface WorkersResponse {
  source: 'file' | 'env' | 'fallback'
  workers: WorkerEntry[]
}

/** Short worker name for a card: the first two words of the sub-domain label
 *  (e.g. "wild-hall-04ae.uzwebfox.workers.dev" → "wild-hall"). The full URL
 *  still shows in the drawer. */
function shortWorker(url: string): string {
  const host = url.replace(/^https?:\/\//, '').split('/')[0]
  const first = host.split('.')[0]
  const words = first.split('-').filter(Boolean)
  return words.slice(0, 2).join('-') || first || url
}

interface TestResult {
  ok: boolean
  reason?: string
  status?: number
  responseMs?: number
  caseCount?: number
  detail?: string
}

const REASON_LABELS: Record<string, string> = {
  timeout: 'Vaqt tugadi',
  http_502: '502 Bad Gateway',
  http_5xx: 'Server xatosi (5xx)',
  http_4xx: "Xato soʻrov (4xx)",
  non_json: 'JSON emas',
  html_response: 'HTML sahifa (worker ishlamaydi)',
  wrong_shape: "Notoʻgʻri format",
  network_error: 'Tarmoq xatosi',
  not_https: 'HTTPS emas',
  private_host: 'Manzil ichki tarmoqqa ishora qiladi',
}

/** Run the REAL worker probe (/api/settings/workers/test) and say the result in a toast. Used by the drawer's button;
 *  it used to toast «test yuborildi» and send nothing, so a test never ran and never reported. */
async function runWorkerTest(url: string, label: string): Promise<TestResult | null> {
  const id = toast.loading(`${label}: sinalmoqda…`)
  let result: (TestResult & { error?: string }) | null = null
  try {
    const res = await fetch('/api/settings/workers/test', {
      method: 'POST',
      headers: privilegedHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ url, timeoutMs: 10000 }),
    })
    const json = (await res.json().catch(() => null)) as (TestResult & { error?: string }) | null
    result = json && typeof json.ok === 'boolean' ? json : null
    if (!result && json?.error) {
      toast.error(`${label}: ${json.error}`, { id })
      return null
    }
  } catch {
    /* handled below */
  }
  if (!result) toast.error(`${label}: testni oʻtkazib boʻlmadi`, { id })
  else if (result.ok) toast.success(`${label}: ishlayapti · ${result.responseMs ?? '-'}ms${result.caseCount ? ` · ${result.caseCount} ish` : ''}`, { id })
  else toast.error(`${label}: ishlamadi · ${REASON_LABELS[result.reason ?? ''] || result.reason || 'xato'}`, { id })
  return result
}

// ---- Updates tab ------------------------------------------------------------------

const UPDATE_ERROR_LABELS: Record<string, string> = {
  dirty_tree: "Ish daraxtida oʻzgarishlar bor va ularni vaqtincha yashirib boʻlmadi",
  wrong_branch: "Server 'main' branchida emas — avtomatik yangilash faqat 'main'da ishlaydi",
  git_unavailable: 'Git ishlamayapti',
  pull_failed: "git pull amalga oshmadi (faqat oldinga siljitish mumkin: mahalliy commitlar boʻlsa toʻxtaydi)",
  busy: 'Yangilash allaqachon davom etmoqda',
  not_supervised: "Server nazoratchisiz ishga tushirilgan — avtomatik qayta ishga tushirib boʻlmaydi",
  job_running: 'Hozir uzoq ish ketmoqda',
}

/** One look at the running server: its commit and when this process started. null = it did not answer (expected mid-restart). */
async function readVersion(): Promise<VersionSnap | null> {
  try {
    const res = await fetch(`/api/settings/version?_=${Date.now()}`, { cache: 'no-store', headers: authHeaders(), signal: AbortSignal.timeout(4000) })
    if (!res.ok) return null
    const j = await res.json()
    const l = j?.local
    return l && typeof l.bootedAt === 'number' ? { sha: typeof l.sha === 'string' ? l.sha : null, bootedAt: l.bootedAt } : null
  } catch {
    return null
  }
}

interface UpdateInfo {
  local: { version: string; sha: string | null; branch: string | null; dirty: boolean; gitAvailable: boolean; bootedAt?: number }
  check?: {
    source: 'git' | 'github' | null
    remote: { sha: string; message: string; author: string; date: string; commitUrl: string } | null
    relation: 'same' | 'behind' | 'ahead' | 'diverged' | 'unknown'
    ahead: number
    behind: number
    updateAvailable: boolean
    error: { code: string; detail: string } | null
    checkedAt: string
  }
}

/** Re-check when the operator comes back to the tab after this long (a push made meanwhile shows up without a click). */
const RECHECK_AFTER_MS = 30_000

function UpdatesTab() {
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [updateState, setUpdateState] = useState<'idle' | 'pulling' | 'restarting' | 'timeout'>('idle')
  const [elapsed, setElapsed] = useState(0)
  const seq = useRef(0)
  const lastAt = useRef(0)

  // Every check asks git for the truth right now (server: `git fetch`, no cache). The previous answer stays on screen
  // while a new one is on its way; only the newest answer is kept.
  const load = useCallback(async () => {
    const mine = ++seq.current
    setChecking(true)
    try {
      const res = await fetch(`/api/settings/version?check=1&_=${Date.now()}`, { cache: 'no-store', headers: authHeaders() })
      const json = await res.json().catch(() => null)
      if (mine !== seq.current) return
      // an error body (401 with APP_API_TOKEN set, 429, 500) is JSON without the fields we read: never store it as data
      if (!res.ok || !json?.local || !json?.check) {
        setFailed(typeof json?.error === 'string' ? json.error : `Server javobi notoʻgʻri (${res.status})`)
        return
      }
      setFailed(null)
      setInfo(json as UpdateInfo)
      lastAt.current = Date.now()
    } catch {
      if (mine === seq.current) setFailed('Serverga ulanib boʻlmadi')
    } finally {
      if (mine === seq.current) setChecking(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const onShow = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastAt.current > RECHECK_AFTER_MS) void load()
    }
    document.addEventListener('visibilitychange', onShow)
    window.addEventListener('focus', onShow)
    return () => {
      document.removeEventListener('visibilitychange', onShow)
      window.removeEventListener('focus', onShow)
    }
  }, [load])

  const check = info?.check
  const problem = failed ?? check?.error?.detail ?? null

  const runUpdate = useCallback(async () => {
    setUpdateState('pulling')
    // what the server is NOW, to recognise the updated one afterwards (an update restarts it, sometimes twice)
    const before = await readVersion()
    const finish = async () => {
      setUpdateState('restarting')
      setElapsed(0)
      const outcome = await waitForUpdate({ read: readVersion, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now, onTick: setElapsed }, before)
      return outcome
    }
    let res: Response
    try {
      res = await fetch('/api/settings/update', { method: 'POST', headers: privilegedHeaders() })
      // a long job (the download, the parties, the filter search) would be cut off by the restart: the person decides
      if (res.status === 409) {
        const b = (await res.clone().json().catch(() => null)) as { error?: string; detail?: string } | null
        if (b?.error === 'job_running') {
          if (!window.confirm(`${b.detail ?? 'Ish ketmoqda.'}\n\nBaribir yangilansinmi?`)) {
            setUpdateState('idle')
            return
          }
          res = await fetch('/api/settings/update?force=1', { method: 'POST', headers: privilegedHeaders() })
        }
      }
    } catch {
      // The connection was cut. During an update that is usually the restart itself (the pull changed a file Next watches and
      // it restarted the server under this very request), not a failure: look at the server instead of assuming.
      const outcome = await finish()
      if (outcome === 'updated') {
        toast.success('Yangilandi — sahifa qayta yuklanmoqda…')
        window.location.reload()
      } else if (outcome === 'unchanged') {
        setUpdateState('idle')
        toast.error('Tarmoq xatosi — serverga ulanib boʻlmadi')
      } else setUpdateState('timeout')
      return
    }
    const body = await res.json().catch(() => null)
    if (!body?.ok) {
      setUpdateState('idle')
      const code = body?.error as string | undefined
      const label = (code && UPDATE_ERROR_LABELS[code]) || body?.detail || 'Yangilash amalga oshmadi'
      // git_unavailable carries the actual reason and the command that fixes it: keep the toast up long enough to copy it
      if (code === 'git_unavailable' && typeof body?.detail === 'string') toast.error(label, { description: body.detail, duration: 30_000 })
      else toast.error(label)
      return
    }
    if (!body.restarting) {
      // Pulled but HEAD didn't move (nothing new despite the check saying
      // so — e.g. someone else already updated it) — no restart needed.
      setUpdateState('idle')
      toast.success('Allaqachon eng soʻnggi versiyada')
      void load()
      return
    }
    const outcome = await finish()
    if (outcome === 'timeout') setUpdateState('timeout')
    else {
      // 'unchanged' here would mean the server answered steadily and never changed although it said it was restarting: reload anyway
      toast.success('Yangilandi — sahifa qayta yuklanmoqda…')
      window.location.reload()
    }
  }, [load])

  const kv = (k: string, v: React.ReactNode) => (
    <div className="kv" key={k}>
      <span className="k">{k}</span>
      {v}
    </div>
  )

  const busy = updateState === 'pulling' || updateState === 'restarting'

  return (
    <div className="dash" style={{ gridTemplateColumns: '1fr 1fr' }}>
      <div className="p-card rise-c">
        <div className="card-h">
          <div className="ico"><GitBranch /></div>
          <h2>Joriy versiya</h2>
          <div className="sp" />
          {check?.updateAvailable && !problem && <span className="badge b-warn">Yangilanish bor</span>}
          {check && !check.updateAvailable && !problem && check.relation === 'same' && <span className="badge b-pos"><Check />Eng soʻnggi</span>}
          {check && !check.updateAvailable && !problem && check.relation === 'ahead' && <span className="badge b-neu">GitHubʼdan oldinda</span>}
          {check && !check.updateAvailable && !problem && check.relation === 'diverged' && <span className="badge b-warn">Ajralib ketgan</span>}
          {problem && <span className="badge b-warn">Tekshirilmadi</span>}
        </div>
        {kv('Versiya', <span className="badge b-neu">{info?.local.version || APP_VERSION}</span>)}
        {kv('Git SHA', <span className="mono">{info?.local.sha || '-'}</span>)}
        {kv('Branch', <span className="mono">{info?.local.branch || 'main'}</span>)}
        {kv("Ish daraxti", <span className="faint">{info ? (info.local.dirty ? "Oʻzgarishlar bor" : "Toza (oʻzgarishsiz)") : '-'}</span>)}
      </div>
      <div className="p-card rise-c">
        <div className="card-h">
          <div className="ico"><Download /></div>
          <h2>GitHubʼdagi soʻnggi</h2>
        </div>
        {kv('SHA', <span className="mono">{check?.remote?.sha?.slice(0, 7) || '-'}</span>)}
        {kv('Commit', <span style={{ fontSize: 12.5, textAlign: 'right', maxWidth: '60%' }}>{check?.remote?.message || '-'}</span>)}
        {kv('Muallif', <span>{check?.remote?.author || '-'}</span>)}
        {kv('Sana', <span className="mono faint">{check?.remote?.date || '-'}</span>)}
        <button className="btn btn-outline" style={{ width: '100%', marginTop: 14 }} onClick={() => void load()} disabled={checking || busy}>
          {checking ? <span className="spinner" /> : <RefreshCw />}
          <span>Qayta tekshirish</span>
        </button>
      </div>
      <div className="p-card rise-c" style={{ gridColumn: '1/-1', textAlign: 'center', padding: 30 }}>
        {updateState === 'pulling' || updateState === 'restarting' ? (
          <div className="empty" style={{ padding: 0 }}>
            <div className="ico" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
              <span className="spinner" style={{ width: 22, height: 22 }} />
            </div>
            <h3>{updateState === 'pulling' ? 'Yangilanish olinmoqda…' : 'Server qayta ishga tushirilmoqda…'}</h3>
            <p style={{ margin: 0 }}>
              {updateState === 'pulling'
                ? 'git pull ishlamoqda.'
                : `Paketlar oʻrnatiladi (Windowsʼda, ayniqsa yirik yangilanishda, 2–5 daqiqagacha), keyin server qayta ishga tushadi va sahifa birinchi marta kompilyatsiya qilinadi. Oyna oʻzi yangilanadi. ${Math.round(elapsed / 1000)}s`}
            </p>
          </div>
        ) : updateState === 'timeout' ? (
          <div className="alert warn" style={{ textAlign: 'left' }}>
            <AlertTriangle />
            <div className="at">
              <b>Server hali javob bermayapti</b>
              <p>Qayta ishga tushirish 10 daqiqadan uzoqroq davom etmoqda. Terminalda «Ready» yozuvi chiqqan boʻlsa, sahifani qoʻlda yangilang; chiqmagan boʻlsa, loglarni tekshiring.</p>
            </div>
            <button className="btn btn-outline btn-sm" style={{ marginLeft: 'auto' }} onClick={() => window.location.reload()}>
              Sahifani yangilash
            </button>
          </div>
        ) : (
          <div className="empty" style={{ padding: 0 }}>
            {(() => {
              const tone = problem ? 'warn' : check?.updateAvailable || check?.relation === 'diverged' ? 'warn' : 'pos'
              const title = problem
                ? 'Tekshirib boʻlmadi'
                : !info
                  ? 'Tekshirilmoqda…'
                  : check?.updateAvailable
                    ? 'Yangilanish mavjud'
                    : check?.relation === 'ahead'
                      ? 'Lokal kod GitHubʼdan oldinda'
                      : check?.relation === 'diverged'
                        ? 'Lokal kod va GitHub ajralib ketgan'
                        : 'Eng soʻnggi versiyada'
              return (
                <>
                  <div className="ico" style={{ background: `var(--${tone}-soft)`, color: `var(--${tone}-text)` }}>
                    {problem || tone === 'warn' ? <AlertTriangle /> : <Check />}
                  </div>
                  <h3>{title}</h3>
                  <p style={{ margin: '0 0 14px' }}>
                    {problem ? (
                      <>
                        {problem}
                        {failed && info ? ' Yuqoridagi maʼlumot oxirgi muvaffaqiyatli tekshiruvdan.' : ''}
                      </>
                    ) : check?.updateAvailable ? (
                      <>
                        GitHubʼda {check.source === 'git' ? <b>{check.behind} ta</b> : 'yangi'} commit bor. Yangilash tugmasi orqali oling, server avtomatik qayta ishga tushadi.
                      </>
                    ) : check?.relation === 'ahead' ? (
                      <>GitHubʼga yuborilmagan <b>{check.ahead} ta</b> lokal commit bor. Yangilanadigan narsa yoʻq.</>
                    ) : check?.relation === 'diverged' ? (
                      <>
                        Lokal <b>{check.ahead}</b> ta, GitHubʼda <b>{check.behind}</b> ta boshqa commit bor, shuning uchun avtomatik yangilab boʻlmaydi. Qoʻlda: <span className="mono">git pull origin main</span>.
                      </>
                    ) : check ? (
                      <>
                        Lokal kod GitHubʼdagi <span className="mono">main</span> bilan bir xil. <span className="mono">git pull</span> talab etilmaydi.
                      </>
                    ) : (
                      'GitHub bilan solishtirilmoqda…'
                    )}
                    {check && !problem && (
                      <span className="faint" style={{ display: 'block', fontSize: 11.5, marginTop: 6 }}>
                        Tekshirildi: {new Date(check.checkedAt).toLocaleTimeString('uz-UZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                        {check.source === 'github' ? ' · git emas, GitHub API orqali (taxminiy)' : ''}
                      </span>
                    )}
                  </p>
                  {check?.updateAvailable && !problem && (
                    <button className="btn btn-outline btn-sm" onClick={() => void runUpdate()} disabled={busy}>
                      <Download />
                      <span>Yangilash</span>
                    </button>
                  )}
                  {problem && (
                    <button className="btn btn-outline btn-sm" onClick={() => void load()} disabled={checking || busy}>
                      <RefreshCw />
                      <span>Qayta urinish</span>
                    </button>
                  )}
                </>
              )
            })()}
          </div>
        )}
      </div>
    </div>
  )
}

// ---- Workers tab ------------------------------------------------------------------

// ---- Tor card (moved out of the topbar — optional infra, lives in Settings) ----
//
// Every scrape already routes through the CF worker pool regardless of Tor,
// so this is informational/optional: a user who never sets Tor up just never
// looks at this card and nothing else in the app nags them about it.

function TorCard() {
  const [state, setState] = useState<'checking' | 'active' | 'inactive'>('checking')

  // manual=true is a click handler (setState there is fine); the mount call
  // below only ever awaits — its state updates land after the await, never
  // synchronously inside the effect body.
  const check = useCallback(async (manual: boolean) => {
    if (manual) {
      setState('checking')
      toast.loading('Tor holati tekshirilmoqda…', { id: 'tor-check', duration: 20_000 })
    }
    try {
      const res = await getTorStatus()
      const running = res.ok && res.data.running
      setState(running ? 'active' : 'inactive')
      if (manual) {
        if (running) toast.success('Tor faol', { id: 'tor-check' })
        else toast.warning("Tor oʻchiq — ixtiyoriy, boshqa hech narsaga taʼsir qilmaydi", { id: 'tor-check' })
      }
    } catch {
      setState('inactive')
      if (manual) toast.error('Tor holatini olib boʻlmadi', { id: 'tor-check' })
    }
  }, [])

  useEffect(() => {
    void check(false)
  }, [check])

  const dot = state === 'active' ? 'd-pos' : state === 'inactive' ? 'd-neg' : 'd-warn'
  const label = state === 'active' ? 'Tor faol' : state === 'inactive' ? "Tor oʻchiq" : 'Tekshirilmoqda…'

  return (
    <div className="p-card rise-c" style={{ marginBottom: 16 }}>
      <div className="card-h">
        <div className="ico"><Shield /></div>
        <h2>Tor</h2>
        <div className="sp" />
        <span className={`p-dot ${dot}`} />
        <span className="faint" style={{ fontSize: 12.5, fontWeight: 600 }}>{label}</span>
      </div>
      <p className="faint" style={{ fontSize: 12.5, margin: '0 0 12px' }}>
        Ixtiyoriy — barcha soʻrovlar Cloudflare workerlar orqali oʻtadi. Tor yoqilmagan boʻlsa ham ilova toʻliq ishlayveradi.
      </p>
      <button className="btn btn-outline btn-sm" onClick={() => void check(true)} disabled={state === 'checking'}>
        {state === 'checking' ? <span className="spinner" /> : <RefreshCw />}
        Tekshirish
      </button>
    </div>
  )
}

function WorkersTab() {
  const [data, setData] = useState<WorkersResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [newUrl, setNewUrl] = useState('')
  const [testing, setTesting] = useState<string | null>(null)
  const [testOut, setTestOut] = useState<React.ReactNode>(null)
  const [adding, setAdding] = useState(false)

  const fetchWorkers = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/settings/workers', { headers: authHeaders() })
      const json = await res.json()
      // An error body (401 with APP_API_TOKEN set, 429, 500…) has no `workers`;
      // treating it as data crashed the whole Settings page on `.workers.length`.
      setData(json && Array.isArray(json.workers) ? json : null)
    } catch {
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchWorkers()
  }, [fetchWorkers])

  const testWorker = async (url: string) => {
    setTesting(url)
    setTestOut(null)
    try {
      const res = await fetch('/api/settings/workers/test', {
        method: 'POST',
        headers: privilegedHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ url, timeoutMs: 10000 }),
      })
      const result: TestResult = await res.json()
      if (result.ok) {
        toast.success(`${url}: OK · ${result.responseMs ?? '-'}ms${result.caseCount ? ` · ${result.caseCount} ish` : ''}`)
        setTestOut(
          <div className="alert info">
            <FlaskConical />
            <div className="at">
              <b>Test oʻtdi</b>
              <p>
                {result.responseMs ?? '-'}ms{result.caseCount ? ` · ${result.caseCount} ta ish topildi` : ''}
              </p>
            </div>
          </div>,
        )
      } else {
        toast.error(`${url}: xato · ${REASON_LABELS[result.reason ?? ''] || result.reason}`)
        setTestOut(
          <div className="alert warn">
            <AlertTriangle />
            <div className="at">
              <b>{REASON_LABELS[result.reason ?? ''] || result.reason || 'Xato'}</b>
              <p>{result.detail || 'Worker javob berdi, lekin jadvalapi formati mos emas. proxy.js ni tekshiring.'}</p>
            </div>
          </div>,
        )
      }
      if (data?.workers.some((w) => w.url === url)) setTimeout(() => void fetchWorkers(), 500)
    } catch {
      toast.error('Testni oʻtkazib boʻlmadi')
    } finally {
      setTesting(null)
    }
  }

  const addWorker = async () => {
    if (!newUrl.trim()) return
    setAdding(true)
    try {
      const res = await fetch('/api/settings/workers', {
        method: 'POST',
        headers: privilegedHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ url: newUrl.trim() }),
      })
      const result = await res.json()
      if (result.ok) {
        setNewUrl('')
        setTestOut(null)
        if (result.trusted === false) {
          toast.warning('Worker qoʻshildi, lekin u siz koʻrsatgan hisobda emas: u orqali ketgan har bir soʻrovni oʻqiy oladi va javobni soxtalashtira oladi. Faqat oʻzingizniki yoki ishongan odamningiz workerini ishlating.', { duration: 12000 })
        } else toast.success('Worker qoʻshildi (workers.json)')
        await fetchWorkers()
      } else {
        const msgs: Record<string, string> = {
          invalid_url: "URL notoʻgʻri. HTTPS boʻlishi kerak",
          duplicate: 'Bu worker allaqachon mavjud',
          missing_url: 'URL kiriting',
          private_host: 'Bu nom ichki tarmoq manziliga ishora qiladi — qoʻshilmaydi',
          unresolved_host: 'Bu nom topilmadi (DNS) — URLni tekshiring',
        }
        toast.error(msgs[result.error] || 'Xato yuz berdi')
      }
    } catch {
      toast.error('Qoʻshib boʻlmadi')
    } finally {
      setAdding(false)
    }
  }

  const removeWorker = async (url: string) => {
    try {
      await fetch(`/api/settings/workers?url=${encodeURIComponent(url)}`, { method: 'DELETE', headers: privilegedHeaders() })
      toast(`${url} oʻchirildi`)
      await fetchWorkers()
    } catch {
      toast.error("Oʻchirib boʻlmadi")
    }
  }

  if (loading && !data) return (
    <div>
      <TorCard />
      <SkRows n={4} />
    </div>
  )

  const src = data?.source === 'file' ? 'workers.json' : data?.source === 'env' ? '.env' : 'Birlamchi'

  return (
    <div>
      <TorCard />
      <div className="p-card rise-c" style={{ padding: 8 }}>
        <div className="filterbar" style={{ margin: '8px 8px 4px' }}>
          <span className="badge b-neu"><Server />Manba: {src}</span>
          <span className="faint" style={{ fontSize: 12 }}>{data?.workers?.length ?? 0} worker</span>
          <div style={{ flex: 1 }} />
          <button
            className="btn btn-outline btn-sm"
            onClick={() => {
              void navigator.clipboard?.writeText('// proxy.js · cloudflare-worker/proxy.js faylini koʻring')
              toast.success('Worker kodi nusxalandi (proxy.js)')
            }}
          >
            <Server />
            <span>Kodni nusxalash</span>
          </button>
        </div>
        <div className="list">
          {(data?.workers ?? []).length === 0 && (
            <div className="empty" style={{ padding: 26 }}>
              <div className="ico"><Server /></div>
              <h3>Worker yoʻq</h3>
              <p>Quyidagi shakl orqali birinchi Cloudflare workerʼni qoʻshing.</p>
            </div>
          )}
          {(data?.workers ?? []).map((w) => (
            <div className="lrow" style={{ cursor: 'default' }} key={w.url}>
              <span className={`p-dot ${w.lastTestResult === 'ok' ? 'd-pos' : w.lastTestResult === 'fail' ? 'd-neg' : 'd-neu'}`} style={{ marginLeft: 6 }} />
              <div className="main-c">
                <b className="mono">{w.url}</b>
                <div className="sub">
                  {w.lastTestedAt
                    ? w.lastTestResult === 'ok'
                      ? `Soʻnggi test: OK`
                      : `Soʻnggi test: xato · ${w.lastTestDetail || ''}`
                    : 'Hali test qilinmagan'}
                </div>
              </div>
              {w.trusted === false && (
                <span className="badge b-warn" title="Bu worker siz koʻrsatgan Cloudflare hisobida emas: u orqali ketgan har bir soʻrovni (STIR, ish raqami, kvitansiya) oʻqiy oladi va javobni soxtalashtira oladi. Faqat ishonchli workerlarni qoldiring.">
                  Begona hisob
                </span>
              )}
              {w.lastTestResult === 'ok' ? (
                <span className="badge b-pos"><Check />OK</span>
              ) : w.lastTestResult === 'fail' ? (
                <span className="badge b-neg"><X />Xato</span>
              ) : null}
              <button className="btn btn-ghost btn-sm" onClick={() => void testWorker(w.url)}>
                {testing === w.url ? <span className="spinner" /> : <FlaskConical />}
                Sinash
              </button>
              <button className="kebab" onClick={() => void removeWorker(w.url)} aria-label="Oʻchirish">
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="p-card rise-c" style={{ marginTop: 16 }}>
        <div className="card-h">
          <div className="ico"><Plus /></div>
          <h2>Yangi worker qoʻshish</h2>
        </div>
        <div className="p-row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="field" style={{ height: 40, flex: 1, minWidth: 220 }}>
            <input
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="https://sud-proxy-5.workers.dev"
              style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}
            />
          </label>
          <button className="btn btn-outline" onClick={() => newUrl.trim() && void testWorker(newUrl.trim())} disabled={!newUrl.trim() || !!testing}>
            <FlaskConical />
            Sinash
          </button>
          <button className="btn btn-primary" onClick={() => void addWorker()} disabled={!newUrl.trim() || adding}>
            {adding ? <span className="spinner" /> : null}
            Qoʻshish
          </button>
        </div>
        <div className="faint" style={{ fontSize: 12, marginTop: 10 }}>
          <span className="mono">{src}</span> ga saqlanadi. Qayta ishga tushirish shart emas.
        </div>
        {testOut && <div style={{ marginTop: 12 }}>{testOut}</div>}
      </div>
    </div>
  )
}

// ---- Health tab ------------------------------------------------------------------

// v208: time-span pills are real now — each window filters the per-worker
// request history client-side (success rate, volume, avg latency all follow).
type Span = 'today' | '7d' | '30d' | 'all'
const SPANS: { value: Span; short: string; label: string; ms: number | null }[] = [
  { value: 'today', short: 'Bugun', label: 'soʻnggi 24 soat', ms: 24 * 3600 * 1000 },
  { value: '7d', short: '7 kun', label: 'soʻnggi 7 kun', ms: 7 * 24 * 3600 * 1000 },
  { value: '30d', short: '30 kun', label: 'soʻnggi 30 kun', ms: 30 * 24 * 3600 * 1000 },
  { value: 'all', short: 'Barcha', label: 'barcha davr', ms: null },
]

function HealthTab() {
  const { look } = useLook()
  const [data, setData] = useState<HealthData | null>(null)
  const [loading, setLoading] = useState(true)
  const [auto, setAuto] = useState(false)
  const [span, setSpan] = useState<Span>('today')
  const [why, setWhy] = useState('') // the server's own reason when it refused (rate limit, token), not a guess

  const load = useCallback(async () => {
    setLoading(true) // v208: "Qayta urinish" now shows the skeleton while retrying
    try {
      const res = await fetch('/api/settings/health', { headers: authHeaders() })
      const json = (await res.json()) as HealthData & { ok?: boolean; error?: string }
      if (json && (json.ok || json.workers)) {
        setData(json)
        setWhy('')
      } else setWhy(typeof json?.error === 'string' ? json.error : '')
    } catch {
      /* keep previous */
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!auto) return
    const t = setInterval(() => void load(), 5000)
    return () => clearInterval(t)
  }, [auto, load])

  // Every number follows the selected span. The server keeps per-hour (recent) and per-day (older) counts on disk, so
  // 7 kun / 30 kun / Barcha reach back past the last restart and past the last few hundred requests; the raw
  // `history` is only the recent window for the drawer and the activity bars.
  const workers = useMemo(() => {
    const ms = SPANS.find((s) => s.value === span)?.ms ?? null
    const now = Date.now()
    return (data?.workers ?? []).map((w) => {
      const st = w.buckets ? spanTotals(w.buckets.map(([t, wd, ok, fail, sum]) => ({ t, w: wd, ok, fail, ms: sum })), now, ms) : recordTotals(w.history, now, ms)
      const h = ms == null ? w.history : w.history.filter((r) => now - r.ts <= ms)
      return { ...w, history: h, totalRequests: st.requests, okCount: st.ok, msSum: st.ms, successRate: st.requests ? st.ok / st.requests : 0 }
    })
  }, [data, span])

  const summary = data?.summary
  const totalReqs = workers.reduce((a, w) => a + w.totalRequests, 0)
  const rate = useMemo(() => (totalReqs ? Math.round((workers.reduce((a, w) => a + w.okCount, 0) / totalReqs) * 100) : 0), [workers, totalReqs])
  const spanLabel = SPANS.find((s) => s.value === span)?.label ?? ''
  const alive = summary?.activeWorkers ?? 0
  const total = summary?.totalWorkers ?? 0
  const avgMs = useMemo(() => (totalReqs ? Math.round(workers.reduce((a, w) => a + w.msSum, 0) / totalReqs) : 0), [workers, totalReqs])

  // Request volume across workers (per-worker buckets → bar chart)
  const vol = useMemo(() => {
    if (!workers.length) return { data: [0], labels: ['-'] }
    return {
      data: workers.map((w) => w.totalRequests),
      labels: workers.map((w, i) => w.label?.slice(0, 10) || `W${i + 1}`),
    }
  }, [workers])
  const hotVol = vol.data.indexOf(Math.max(...vol.data))

  const openWorker = (w: WorkerHealth) => {
    openProtoDrawer(
      w.label || w.workerUrl,
      <div>
        <DwSection title="Soʻnggi soʻrovlar">
          {w.history.length === 0 ? (
            <div className="faint" style={{ fontSize: 12 }}>Tarix boʻsh</div>
          ) : (
            <div className="dw-req">
              {w.history.slice(-12).reverse().map((r, i) => (
                <div key={i}>
                  <span className={`p-dot ${r.ok ? 'd-pos' : 'd-neg'}`} />
                  <span className="mono faint">{new Date(r.ts).toLocaleTimeString('uz-UZ', { hour12: false })}</span>
                  <span className="o">{r.origin}</span>
                  {r.ok ? <span className="mono faint">{r.ms}ms</span> : <span className="badge b-neg" style={{ height: 20 }}>xato</span>}
                </div>
              ))}
            </div>
          )}
        </DwSection>
        <DwSection title="Faollik">
          <div className="spark" style={{ height: 44 }}>
            {w.history.slice(-24).map((r, i) => (
              <i key={i} className={r.ok ? '' : 'f'} style={{ height: Math.min(44, 10 + r.ms / 8) }} />
            ))}
          </div>
        </DwSection>
      </div>,
      w.workerUrl,
      {
        eyebrow: 'Worker',
        badges: (
          <>
            <span className={`badge ${w.status === 'alive' ? 'b-pos' : 'b-neg'}`} style={{ height: 26 }}>{w.status === 'alive' ? 'Faol' : "Oʻlik"}</span>
            <span className={`badge ${w.successRate >= 0.9 ? 'b-pos' : w.successRate >= 0.6 ? 'b-warn' : 'b-neg'}`} style={{ height: 26 }}>
              Muvaffaqiyat {Math.round(w.successRate * 100)}%
            </span>
            <span className="badge b-neu" style={{ height: 26 }}>{w.totalRequests} soʻrov</span>
          </>
        ),
        footer: (
          <button className="btn btn-primary" onClick={() => void runWorkerTest(w.workerUrl, w.label || w.workerUrl).then(() => void load())}>
            <FlaskConical />
            <span>Workerni sinash</span>
          </button>
        ),
      },
    )
  }

  if (loading && !data) return <SkRows n={4} />
  if (!data)
    return <EmptyBlock icon={<Activity />} title="Holat olinmadi" hint={why || "Server /api/settings/health javob bermadi."} action={<button className="btn btn-outline btn-sm" onClick={() => void load()}>Qayta urinish</button>} />

  return (
    <div>
      <div className="filterbar">
        <div className="seg">
          {SPANS.map((s) => (
            <button key={s.value} className={span === s.value ? 'on' : ''} onClick={() => setSpan(s.value)}>
              {s.short}
            </button>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        <div className="p-row" style={{ gap: 8 }}>
          <span className="faint" style={{ fontSize: 12 }}>Avto-yangilash (5s)</span>
          <button className={`toggle ${auto ? 'on' : ''}`} id="autoR" onClick={() => setAuto((a) => !a)} aria-label="Avto-yangilash" />
        </div>
      </div>

      <div className="dash" style={{ gridTemplateColumns: '1fr 1.15fr' }}>
        <div className="p-card rise-c">
          <div className="card-h">
            <div className="ico"><Activity /></div>
            <h2>Umumiy holat</h2>
            <div className="sp" />
            <span className={`badge ${rate >= 80 ? 'b-pos' : 'b-warn'}`}>{rate >= 80 ? "Sogʻlom" : 'Beqaror'}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'center', padding: '6px 0 2px' }}>
            <Dial pct={rate} size={240} zones={HEALTH_ZONES} unit="%" label="Muvaffaqiyat" id="health-overall" />
          </div>
          <div className="health-grid" style={{ marginTop: 8 }}>
            <div>
              <div className="lbl" style={look === 'navy' ? { fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--text-3)', fontWeight: 600 } : { fontSize: 12, color: 'var(--text-3)', fontWeight: 600 }}>
                Jami soʻrov
              </div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 600, marginTop: 4 }}>{totalReqs}</div>
            </div>
            <div>
              <div className="lbl" style={look === 'navy' ? { fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--text-3)', fontWeight: 600 } : { fontSize: 12, color: 'var(--text-3)', fontWeight: 600 }}>
                Oʻrtacha javob
              </div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 600, marginTop: 4 }}>
                {avgMs}
                <span style={{ color: 'var(--text-3)', fontSize: 14 }}>ms</span>
              </div>
            </div>
            <div>
              <div className="lbl" style={look === 'navy' ? { fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--text-3)', fontWeight: 600 } : { fontSize: 12, color: 'var(--text-3)', fontWeight: 600 }}>
                Faol worker
              </div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 600, marginTop: 4 }}>
                {alive}
                <span style={{ color: 'var(--text-3)', fontSize: 14 }}>/{total}</span>
              </div>
            </div>
          </div>
        </div>
        <div className="p-card rise-c">
          <div className="card-h">
            <div className="ico"><Zap /></div>
            <h2>Soʻrov hajmi</h2>
            <div className="sp" />
            <span className="faint" style={{ fontSize: 12 }}>workerlar boʻyicha</span>
          </div>
          <BarChart data={vol.data} labels={vol.labels} hotIdx={hotVol} unit=" soʻrov" />
          <div className="faint" style={{ fontSize: 12, marginTop: 6, textAlign: 'center' }}>Ustun ustiga bosing</div>
        </div>
      </div>

      <div className="section-head" style={{ margin: '22px 0 14px' }}>
        <h2>Workerlar boʻyicha</h2>
        <span className="count">{total}</span>
        <div className="sp" />
        <span className="faint" style={{ fontSize: 12 }}>kartani bosing · soʻrovlar tarixi</span>
      </div>
      <div className="wcards">
        {workers.length === 0 && (
          <div className="empty" style={{ gridColumn: '1/-1' }}>
            <div className="ico"><Server /></div>
            <h3>Worker yoʻq</h3>
            <p>Workerlar boʻlimidan qoʻshing. Holat shu yerda koʻrinadi.</p>
          </div>
        )}
        {workers.map((w) => {
          const r = Math.round(w.successRate * 100)
          const failIdx = w.history.slice(-16).map((h, i) => (h.ok ? -1 : i)).filter((i) => i >= 0)
          const spark = w.history.slice(-16).map((h) => Math.max(2, Math.min(12, h.ms / 40)))
          return (
            <div className="wcard" key={w.workerUrl} onClick={() => openWorker(w)}>
              <div className="p-row">
                <span className={`p-dot ${r >= 90 ? 'd-pos' : r >= 60 ? 'd-warn' : 'd-neg'}`} />
                <b className="mono" title={w.workerUrl} style={{ fontSize: 13, flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{w.label || shortWorker(w.workerUrl)}</b>
                <span className={`badge ${r >= 90 ? 'b-pos' : r >= 60 ? 'b-warn' : 'b-neg'}`}>{r >= 90 ? "Sogʻlom" : r >= 60 ? 'Sekin' : "Oʻlik"}</span>
              </div>
              <div className="p-row" style={{ gap: 14, marginTop: 12 }}>
                <div style={{ flex: '0 0 auto' }}>
                  <Dial pct={r} size={92} zones={WORKER_ZONES} unit="%" id={`health-${w.workerUrl}`} />
                </div>
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="p-row" style={{ justifyContent: 'space-between' }}>
                    <span className="faint" style={{ fontSize: 11 }}>Soʻrovlar</span>
                    <b className="mono" style={{ fontSize: 13 }}>{w.totalRequests}</b>
                  </div>
                  <div className="p-row" style={{ justifyContent: 'space-between' }}>
                    <span className="faint" style={{ fontSize: 11 }}>Javob</span>
                    <b className="mono" style={{ fontSize: 13 }}>{w.lastResponseTimeMs != null ? `${w.lastResponseTimeMs}ms` : '-'}</b>
                  </div>
                  <Spark values={spark} failIdx={failIdx} px={1.6} />
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ---- the view ---------------------------------------------------------------------

type SetTab = 'looks' | 'updates' | 'workers' | 'health' | 'orders' | 'vlm' | 'telegram' | 'db' | 'security'

export function SettingsView() {
  const [tab, setTab] = useState<SetTab>('workers')
  const tabsRef = useRef<HTMLDivElement>(null)
  const tabThumb = useThumb(tabsRef, [tab])

  useEffect(() => {
    document.title = 'Sozlamalar · Sud tizimi'
  }, [])

  return (
    <div>
      <div className="hero" style={{ marginBottom: 14 }}>
        <div className="eyebrow">Tizim boshqaruvi</div>
        <h1>Sozlamalar</h1>
        <p>Yangilanishlar, Cloudflare workerlar va tarmoq holatini boshqaring.</p>
      </div>

      <div className={`set-tabs${tabThumb.thumb ? ' has-thumb' : ''}${tabThumb.ready ? ' thumb-ready' : ''}`} ref={tabsRef}>
        {tabThumb.thumb && <span className="thumb" style={thumbVars(tabThumb.thumb)} aria-hidden="true" />}
        <button className={`set-tab ${tab === 'looks' ? 'on' : ''}`} onClick={() => setTab('looks')}>
          <Palette />
          Koʻrinish
        </button>
        <button className={`set-tab ${tab === 'updates' ? 'on' : ''}`} onClick={() => setTab('updates')}>
          <GitBranch />
          Yangilanishlar
        </button>
        <button className={`set-tab ${tab === 'workers' ? 'on' : ''}`} onClick={() => setTab('workers')}>
          <Server />
          Workerlar
        </button>
        <button className={`set-tab ${tab === 'health' ? 'on' : ''}`} onClick={() => setTab('health')}>
          <Activity />
          Holat
        </button>
        <button className={`set-tab ${tab === 'orders' ? 'on' : ''}`} onClick={() => setTab('orders')}>
          <Library />
          Qarorlar
        </button>
        <button className={`set-tab ${tab === 'vlm' ? 'on' : ''}`} onClick={() => setTab('vlm')}>
          <ScanEye />
          Captcha
        </button>
        <button className={`set-tab ${tab === 'telegram' ? 'on' : ''}`} onClick={() => setTab('telegram')}>
          <Send />
          Telegram
        </button>
        <button className={`set-tab ${tab === 'db' ? 'on' : ''}`} onClick={() => setTab('db')}>
          <Database />
          Baza
        </button>
        <button className={`set-tab ${tab === 'security' ? 'on' : ''}`} onClick={() => setTab('security')}>
          <ShieldCheck />
          Xavfsizlik
        </button>
      </div>

      {tab === 'looks' && <AppearanceTab />}
      {tab === 'updates' && <UpdatesTab />}
      {tab === 'workers' && <WorkersTab />}
      {tab === 'health' && <HealthTab />}
      {tab === 'orders' && <OrdersTab />}
      {tab === 'vlm' && <VlmTab />}
      {tab === 'telegram' && <TelegramTab />}
      {tab === 'db' && <DbTab />}
      {tab === 'security' && <SecurityTab />}
    </div>
  )
}
