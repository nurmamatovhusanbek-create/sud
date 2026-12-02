'use client'

/**
 * App shell — v18 layout (sud-tizimi-ui-v18.html): the 248px navy sidebar
 * (brand «Sud tizimi · by Nurmamatov», Ish maydoni nav group with Kuzatuv and
 * Statistika last, Tizim group, live worker sysstat footer) + the topbar
 * (menu button on mobile, ⌘K search, bell).
 *
 * v18 bell: each notification leads with the COUNTERPARTY company (matched
 * from the cached CompanyStats by case number) and a numeric DD.MM date.
 * Click still lands on the companyʼs Majlislar section.
 *
 * Tor status/check lives in Settings › Workerlar now, not here — it's
 * optional infrastructure (every scrape already routes through the CF
 * worker pool regardless of Tor), so it no longer occupies the topbar for
 * users who never set it up.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTheme } from '@/lib/theme'
import { useMotion } from '@/lib/motion'
import { useLook } from '@/lib/look'
import { IconGradientDefs } from '@/components/ui-custom/solid-icons'
import {
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  Eye,
  FileText,
  Gavel,
  ScrollText,
  Menu,
  Moon,
  Receipt,
  Settings,
  Sun,
  Zap,
  ZapOff,
} from 'lucide-react'
import { useAppStore, WORKSPACE_NAV, type SectionKey } from '@/lib/store/app-store'
import { useTabCounts } from '@/lib/tab-counts'
import { daysUntilIso, upcomingOf, watched } from '@/lib/registry'
import { useRegistryVersion } from '@/lib/use-registry'
import { getHealth } from '@/lib/api-client'
import { getCached } from '@/lib/cache'
import type { CompanyStats } from '@/lib/api-types'
import { cn } from '@/lib/utils'
import { toast } from '@/lib/notify'
import { BrandMark } from '@/components/proto/brand-mark'
import { thumbVars, useThumb } from '@/lib/use-thumb'
import { useBusy } from '@/lib/net-activity'
import { DateTile, dateParts, daysLabel } from '@/components/proto/date-tile'

const NAV_ICONS: Record<string, React.ReactNode> = {
  bills: <Receipt />,
  cases: <Gavel />,
  hearings: <CalendarDays />,
  profile: <Building2 />,
  kuzatuv: <Eye />,
  overview: <BarChart3 />,
  orders: <ScrollText />,
}

interface Notif {
  stir: string
  name?: string
  isoDate: string
  court?: string
  caseNumber?: string
  time?: string
  judge?: string
}

/** Watched companies' hearings within the 7-day alert window — EVERY hearing, not one per company. */
function computeAlerts(): Notif[] {
  const out: Notif[] = []
  const now = Date.now()
  for (const w of watched()) {
    for (const h of upcomingOf(w.meta)) {
      const days = daysUntilIso(h.iso, now)
      if (days === null || days < 0 || days > 7) continue
      out.push({ stir: w.stir, name: w.name, isoDate: h.iso, court: h.court, caseNumber: h.caseNumber, time: h.time, judge: h.judge })
    }
  }
  return out.sort((a, b) => a.isoDate.localeCompare(b.isoDate) || (a.time || '').localeCompare(b.time || ''))
}

const noopSubscribe = () => () => {}
/** Hydration probe — false on the server + first client render, true after. */
function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false)
}

/**
 * v18: the alert title is the OTHER party of the case. We match the case
 * number inside the company's cached stats (10-min server memoization means
 * this is free); without a match we fall back to the watched company name.
 */
function counterpartyFor(stir: string, caseNumber?: string, fallback?: string): string {
  if (caseNumber) {
    const stats = getCached<CompanyStats>(`stats:${stir}`)
    const hit = stats?.cases?.find((c) => c.caseNumber === caseNumber)
    if (hit?.counterparty) return hit.counterparty
  }
  return fallback || `STIR ${stir}`
}

function BellPopover() {
  const { look } = useLook()
  const openCompany = useAppStore((s) => s.openCompany)
  const [open, setOpen] = useState(false)
  const rv = useRegistryVersion()
  // v206: hydration gate — computeAlerts() reads the localStorage registry.
  const hydrated = useHydrated()
  const alerts = useMemo(() => (hydrated ? computeAlerts() : []), [rv, hydrated])
  const rootRef = useRef<HTMLDivElement>(null)

  // Outside click closes the popover
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [open])

  return (
    <div className="bellwrap" ref={rootRef}>
      <button
        className="bell"
        title="Bildirishnomalar"
        aria-label="Bildirishnomalar"
        onClick={(e) => {
          e.stopPropagation()
          setOpen((o) => !o)
        }}
      >
        <Bell />
        {alerts.length > 0 && <span className="cbadge" key={alerts.length}>{alerts.length > 99 ? "99+" : alerts.length}</span>}
      </button>
      {open && (
        <div className="pop" onClick={(e) => e.stopPropagation()}>
          <div className="pop-h">
            <b>Bildirishnomalar</b>
            {alerts.length > 0 && <span className="badge b-warn">{alerts.length}</span>}
          </div>
          <div className="pop-list">
            {alerts.length === 0 ? (
              <div className="empty" style={{ padding: 26 }}>
                <div className="ico">
                  <CalendarDays />
                </div>
                <h3>Bildirishnoma yoʻq</h3>
              </div>
            ) : (
              alerts.map((a, i) => {
                const party = counterpartyFor(a.stir, a.caseNumber, a.name)
                return (
                  <div
                    key={`${a.stir}-${i}`}
                    className="notif"
                    onClick={() => {
                      setOpen(false)
                      openCompany(a.stir, { name: a.name }, 'hearings')
                    }}
                  >
                    {look === 'navy' ? (
                      <>
                        <div className="ni b-warn">
                          <CalendarDays />
                        </div>
                        <div className="nt">
                          <b>{party}</b>
                          <span>
                            {`${String(a.isoDate.split('-')[2]).padStart(2, '0')}.${String(a.isoDate.split('-')[1]).padStart(2, '0')}`} · {a.court || ''}
                            {a.time ? ` · ${a.time}` : ''}
                          </span>
                        </div>
                      </>
                    ) : (
                      <>
                        <DateTile iso={a.isoDate} size="sm" near />
                        <div className="nt">
                          <b>{party}</b>
                          <span>
                            {a.court || 'Sud'}
                            {a.time ? ` · ${a.time}` : ''}
                          </span>
                          <span className="nd">{daysLabel(dateParts(a.isoDate)?.days ?? null)}</span>
                        </div>
                      </>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** A nav group whose active mark SLIDES from the old item to the new one (the indicator is one element, moved with transform only) */
function ThumbNav({ label, activeKey, children }: { label: string; activeKey: string; children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null)
  const { thumb, ready } = useThumb(ref, [activeKey])
  return (
    <nav className={`nav${thumb ? ' has-thumb' : ''}${ready ? ' thumb-ready' : ''}`} aria-label={label} ref={ref}>
      {thumb && <span className="thumb" style={thumbVars(thumb)} aria-hidden="true" />}
      {children}
    </nav>
  )
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const busy = useBusy()
  // the registry could not be saved (browser storage full): say so once instead of losing changes silently
  useEffect(() => {
    let told = false
    const onFull = () => {
      if (told) return
      told = true
      toast.warning('Brauzer xotirasi toʻlgan', { description: 'Oxirgi oʻzgarish saqlanmadi. Brauzer sozlamalarida sayt maʼlumotlarini tozalang yoki kuzatuvdagi kompaniyalarni kamaytiring.' })
    }
    window.addEventListener('sud:storage-full', onFull)
    return () => window.removeEventListener('sud:storage-full', onFull)
  }, [])
  const view = useAppStore((s) => s.view)
  const section = useAppStore((s) => s.section)
  const surface = useAppStore((s) => s.surface)
  const company = useAppStore((s) => s.activeCompany)
  const goLauncher = useAppStore((s) => s.goLauncher)
  const setSurface = useAppStore((s) => s.setSurface)
  const setSection = useAppStore((s) => s.setSection)
  const setCommandOpen = useAppStore((s) => s.setCommandOpen)
  const setCommandPurpose = useAppStore((s) => s.setCommandPurpose)
  const { theme, setTheme } = useTheme()
  const { motion, setMotion } = useMotion()
  const [sideOpen, setSideOpen] = useState(false)
  // Escape closes the drawer (it covers its own hamburger; the scrim also closes it).
  useEffect(() => {
    if (!sideOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSideOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sideOpen])
  const [workerStat, setWorkerStat] = useState<{ alive: number; total: number } | null>(null)
  // Post-hydration registry read via useSyncExternalStore: server snapshot is 0,
  // the client snapshot re-checks after hydration.
  const watchCount = useSyncExternalStore(
    (cb) => {
      window.addEventListener('sud:registry-changed', cb)
      window.addEventListener('storage', cb)
      return () => {
        window.removeEventListener('sud:registry-changed', cb)
        window.removeEventListener('storage', cb)
      }
    },
    () => watched().length,
    () => 0,
  )
  const hydrated = useHydrated()
  const counts = useTabCountsSafe()

  // sysstat footer — light poll of the worker health summary
  useEffect(() => {
    let alive = true
    const poll = async () => {
      try {
        const res = await getHealth()
        if (!res.ok) return
        const s = (res.data ?? {}) as { summary?: { activeWorkers?: number; totalWorkers?: number } }
        if (alive && s.summary && typeof s.summary.totalWorkers === 'number') {
          setWorkerStat({ alive: s.summary.activeWorkers ?? 0, total: s.summary.totalWorkers })
        }
      } catch {
        /* footer is cosmetic — stay silent */
      }
    }
    void poll()
    const t = setInterval(poll, 60_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])

  const inWorkspace = surface === 'main' && view === 'company' && !!company

  const goWorkspaceSection = (key: SectionKey) => {
    setSideOpen(false)
    // Inside a company workspace the tab just switches section (even when a
    // global surface like Kuzatuv/Sozlamalar is layered on top). From the
    // launcher (main menu) there is no company context to switch, so choose a
    // company first and land straight on the picked function.
    if (useAppStore.getState().view === 'company' && company) {
      setSurface('main')
      setSection(key)
      return
    }
    useAppStore.getState().setPendingSection(key)
    setCommandPurpose('search')
    setCommandOpen(true)
  }

  const navClick = (key: SectionKey | 'kuzatuv' | 'orders') => {
    if (key === 'orders') {
      setSideOpen(false)
      setSurface('orders')
      return
    }
    if (key === 'kuzatuv') {
      setSideOpen(false)
      setSurface('watchlist')
      return
    }
    goWorkspaceSection(key)
  }

  const navActive = (key: SectionKey | 'kuzatuv' | 'orders') => {
    if (key === 'orders') return surface === 'orders'
    if (key === 'kuzatuv') return surface === 'watchlist'
    return inWorkspace && section === key
  }

  const pipFor = (key: SectionKey | 'kuzatuv' | 'orders'): number | undefined => {
    if (!hydrated) return undefined
    if (key === 'kuzatuv') return watchCount || undefined
    if (key === 'bills') return counts.bills
    if (key === 'cases') return counts.cases
    if (key === 'hearings') return counts.hearings
    return undefined
  }

  return (
    <div className="app-frame">
      <IconGradientDefs />
      <a className="skip-link" href="#main">Asosiy qismga oʻtish</a>
      {sideOpen && <div className="side-scrim" onClick={() => setSideOpen(false)} aria-hidden />}
      <aside className={cn('side', sideOpen && 'open')} aria-label="Global navigatsiya">
        <button className="brand" onClick={goLauncher} aria-label="Bosh sahifa">
          <span className="logo" aria-hidden>
            <BrandMark />
          </span>
          <span>
            <b>Sud tizimi</b>
            <span>by Nurmamatov</span>
          </span>
        </button>

        <div className="nav-label">Ish maydoni</div>
        <ThumbNav label="Ish maydoni" activeKey={`${surface}:${section}`}>
          {WORKSPACE_NAV.map((n) => (
            <button key={n.key} className={navActive(n.key) ? 'on' : ''} onClick={() => navClick(n.key)}>
              {NAV_ICONS[n.key]}
              {n.label}
              {pipFor(n.key) !== undefined && <span className="pip">{pipFor(n.key)}</span>}
            </button>
          ))}
        </ThumbNav>

        <div className="nav-label">Tizim</div>
        <ThumbNav label="Tizim" activeKey={`${surface}:${section}`}>
          <button className={surface === 'documents' ? 'on' : ''} onClick={() => { setSideOpen(false); setSurface('documents') }}>
            <FileText />
            Hujjatlar
          </button>
          <button className={surface === 'settings' ? 'on' : ''} onClick={() => { setSideOpen(false); setSurface('settings') }}>
            <Settings />
            Sozlamalar
          </button>
        </ThumbNav>

        <div className="side-spacer" />
        <button
          className="sysstat"
          data-state={!workerStat ? 'checking' : workerStat.total === 0 || workerStat.alive === 0 ? 'down' : workerStat.alive < workerStat.total ? 'degraded' : 'ok'}
          onClick={() => { setSideOpen(false); setSurface('settings') }}
        >
          <span className="pulse" />
          <span>
            <b>{workerStat ? `${workerStat.alive}/${workerStat.total} worker faol` : 'Workerlar tekshirilmoqda'}</b>
            <small>{!workerStat ? 'Tarmoq holati' : workerStat.total === 0 ? 'Worker sozlanmagan' : workerStat.alive === 0 ? 'Hech biri javob bermayapti' : workerStat.alive < workerStat.total ? `${workerStat.total - workerStat.alive} tasi javob bermayapti` : 'Hammasi ishlayapti'}</small>
          </span>
        </button>
        <div className="side-foot">
          <button
            className="rail-mini"
            title="Mavzu"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label="Mavzu almashtirish"
          >
            <Sun className="theme-icon-light" style={{ width: 18, height: 18 }} />
            <Moon className="theme-icon-dark" style={{ width: 18, height: 18 }} />
          </button>
          <button
            className="rail-mini"
            title={motion === 'auto' ? 'Animatsiya: tizim sozlamasiga qarab (bosing: yoqish)' : motion === 'on' ? 'Animatsiya: doim yoqilgan (bosing: oʻchirish)' : 'Animatsiya: oʻchiq (bosing: tizimga qaytish)'}
            onClick={() => setMotion(motion === 'auto' ? 'on' : motion === 'on' ? 'off' : 'auto')}
            aria-label={`Animatsiya: ${motion === 'auto' ? 'avto' : motion === 'on' ? 'yoqilgan' : 'oʻchiq'}`}
            data-motion-state={motion}
          >
            {motion === 'off' ? <ZapOff style={{ width: 18, height: 18 }} /> : <Zap style={{ width: 18, height: 18 }} fill={motion === 'on' ? 'currentColor' : 'none'} />}
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className={`topload${busy ? ' on' : ''}`} role="progressbar" aria-hidden={!busy} aria-label="Yuklanmoqda" />
          <button className="menu-btn" aria-label="Menyu" onClick={() => setSideOpen((o) => !o)}>
            <Menu style={{ width: 18, height: 18 }} />
          </button>
          {surface !== 'documents' && surface !== 'settings' ? (
            <button
              className="searchbox"
              onClick={() => {
                setCommandPurpose('search')
                setCommandOpen(true)
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <circle cx="11" cy="11" r="7" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <span>STIR, ish raqami yoki kvitansiya boʻyicha qidiring…</span>
              <span className="kbd">
                <kbd>⌘</kbd>
                <kbd>K</kbd>
              </span>
            </button>
          ) : (
            <div style={{ flex: 1 }} />
          )}
          <div className="top-right">
            <BellPopover />
          </div>
        </header>
        <div className="scroll">
          {/* the server HTML is drawn with the DEFAULT look and with no saved data (zeros, no recent companies): a page of another look, or with companies, would flash that wrong first picture
              until the scripts hydrate it. Hidden (not removed: no layout jump) until then. */}
          <main className="page" id="main" style={hydrated ? undefined : { visibility: 'hidden' }}>{children}</main>
        </div>
      </div>
    </div>
  )
}

/** useTabCounts with a STABLE cached snapshot (getSnapshot must not return a
 *  fresh object per call — that spins useSyncExternalStore into an infinite
 *  re-render loop and crashes the app). */
const EMPTY_COUNTS: { bills?: number; cases?: number; hearings?: number } = {}
let tabCountsSnap: { bills?: number; cases?: number; hearings?: number } = EMPTY_COUNTS
function useTabCountsSafe(): { bills?: number; cases?: number; hearings?: number } {
  return useSyncExternalStore(subscribeTabCounts, getTabCountsSnap, () => EMPTY_COUNTS)
}
function subscribeTabCounts(cb: () => void): () => void {
  return useTabCounts.subscribe(cb)
}
function getTabCountsSnap(): { bills?: number; cases?: number; hearings?: number } {
  const s = useTabCounts.getState()
  if (s.bills !== tabCountsSnap.bills || s.cases !== tabCountsSnap.cases || s.hearings !== tabCountsSnap.hearings) {
    tabCountsSnap = { bills: s.bills, cases: s.cases, hearings: s.hearings }
  }
  return tabCountsSnap
}
