'use client'

/**
 * Watchlist — the prototypeʼs Kuzatuv surface: hero, the imminent-hearings
 * alert strip, the upcoming datecards and the watched companies grid with
 * hover-remove. Data is enriched per company (stats + hearings, staggered)
 * and cached into the registry meta so home cards and the bell stay in sync.
 */

import { SharedOpponentsCard } from '@/components/sections/shared-opponents'
import { DataGapsCard } from '@/components/sections/data-gaps'
import { winRate } from '@/core/rates'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CalendarDays, ChevronDown, Eye, Plus, RefreshCw, X } from 'lucide-react'
import { EmptyBlock, CardStats, grp, initials } from '@/components/proto/primitives'
import { DateTile, HearingWhen } from '@/components/proto/date-tile'
import { useLook } from '@/lib/look'
import { useAppStore } from '@/lib/store/app-store'
import { refreshRating } from '@/lib/enrich'
import { companyFactsPatch, daysUntilIso, futureUpcoming, hearingMetaPatch, orderCasesPatch, patchMeta, patchRecord, setWatched, watched, type CompanyRecord, type UpcomingHearing } from '@/lib/registry'
import { useRegistryVersion } from '@/lib/use-registry'
import { getStats, getUpcomingHearings } from '@/lib/api-client'
import { toast } from '@/lib/notify'
import { useTelegramWatch } from '@/hooks/use-telegram-watch'
import type { TelegramWatchEntry } from '@/lib/api-client'

const MONTHS = ['Yan', 'Fev', 'Mar', 'Apr', 'May', 'Iyn', 'Iyl', 'Avg', 'Sen', 'Okt', 'Noy', 'Dek']

interface HearingRow {
  stir: string
  name?: string
  isoDate: string
  court?: string
  caseNumber?: string
  time?: string
  judge?: string
}

function RemovableCard({ rec, onUnwatch, onRefresh }: { rec: CompanyRecord; onUnwatch: (stir: string) => void; onRefresh: (stir: string) => Promise<void> }) {
  const openCompany = useAppStore((s) => s.openCompany)
  const meta = rec.meta
  const [refreshing, setRefreshing] = useState(false)
  const refresh = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (refreshing) return
    setRefreshing(true)
    void onRefresh(rec.stir)
      .catch(() => toast.error('Yangilashda xatolik — manbalar javob bermadi'))
      .finally(() => setRefreshing(false))
  }
  return (
    <div className="ccard" onClick={() => openCompany(rec.stir, { name: rec.name })}>
      <div className="cc-head">
        <div className="mono-tile">{initials(rec.name || '')}</div>
        <div className="cc-id">
          <div className="nm">{rec.name || `STIR ${grp(rec.stir)}`}</div>
          <div className="tin">{grp(rec.stir)}</div>
        </div>
        {/* Hover tools (top-right): refresh + remove — unchanged behavior. */}
        <div className="ccard-tools">
          <button className="ccard-act" title="Yangilash" aria-label="Yangilash" onClick={refresh}>
            {refreshing ? <span className="spinner" style={{ width: 13, height: 13 }} /> : <RefreshCw />}
          </button>
          <button
            className="ccard-act ccard-act-danger"
            title="Kuzatuvdan olib tashlash"
            aria-label="Kuzatuvdan olib tashlash"
            onClick={(e) => {
              e.stopPropagation()
              onUnwatch(rec.stir)
            }}
          >
            <X />
          </button>
        </div>
      </div>
      <CardStats score={meta?.score} rating={meta?.rating} hearingIso={futureUpcoming(meta)[0]?.iso /* a hearing that has passed is not «keyingi» */} />
    </div>
  )
}

/** a company the bot's admin approved («Telegram orqali kuzatilayotgan»): opening it works as for any company (the workflows are started by the person); ✕ takes it off the list only */
function TelegramCard({ e, onRemove }: { e: TelegramWatchEntry; onRemove: (tin: string) => void }) {
  const openCompany = useAppStore((s) => s.openCompany)
  return (
    <div className="ccard" onClick={() => openCompany(e.tin, { name: e.name })}>
      <div className="cc-head">
        <div className="mono-tile">{initials(e.name || '')}</div>
        <div className="cc-id">
          <div className="nm">{e.name || `STIR ${grp(e.tin)}`}</div>
          <div className="tin">{grp(e.tin)}</div>
        </div>
        <div className="ccard-tools">
          <button
            className="ccard-act ccard-act-danger"
            title="Telegram kuzatuvidan olib tashlash"
            aria-label="Telegram kuzatuvidan olib tashlash"
            onClick={(ev) => {
              ev.stopPropagation()
              onRemove(e.tin)
            }}
          >
            <X />
          </button>
        </div>
      </div>
      <div className="faint" style={{ fontSize: 12, lineHeight: 1.5, gridColumn: '2 / -1' }}>
        {e.by.length > 0 ? `Soʻragan: ${e.by.map((b) => b.name).join(', ')} · ` : ''}
        {e.scraped ? 'ilovada maʼlumoti bor' : 'hali oʻqilmagan: ochib, yuklashni oʻzingiz boshlang'}
      </div>
    </div>
  )
}

export function WatchlistView() {
  const { look } = useLook()
  const openCompany = useAppStore((s) => s.openCompany)
  const setCommandOpen = useAppStore((s) => s.setCommandOpen)
  const setCommandPurpose = useAppStore((s) => s.setCommandPurpose)
  const rv = useRegistryVersion()
  const tg = useTelegramWatch()
  const [view, setView] = useState<'own' | 'telegram'>('own')
  const [hydrated, setHydrated] = useState(false)
  const [tick, setTick] = useState(0)
  const enrichedRef = useRef<Set<string>>(new Set())

  useEffect(() => setHydrated(true), [])

  const items = useMemo(() => (hydrated ? watched() : []), [hydrated, rv, tick])

  // Enrichment (clicked, never automatic) — results
  // land in registry meta so every surface (home, bell) benefits. Each company
  // is enriched when asked (no fetch loop from registry-change bumps).
  // v204 (P-E): extracted into enrichCompany() so the per-card refresh button
  // can re-run it for ONE company; also stores the chamber rating (score +
  // category) that getStats already fetches.
  // v206: `force` — the per-card refresh passes force=true so the server
  // bypasses its 60s caches (stats route clears the court-case cache for the
  // TIN; statsCache itself is skipped). Forced runs go SEQUENTIAL (stats →
  // hearings) so the hearings read sees the freshly-cleared court cache.
  // Both sources failing now THROWS so the card can toast the error —
  // before, failures were swallowed and the button looked dead.
  const enrichCompany = useRef(async (stir: string, force = false): Promise<void> => {
    if (!force && enrichedRef.current.has(stir)) return
    enrichedRef.current.add(stir)
    let statsOk = false
    let hearingsOk = false
    // the rating does not wait for the court searches (see refreshRating)
    const ratingDone = refreshRating(stir, force).then(() => setTick((t) => t + 1))
    try {
      const applyStats = (res: Awaited<ReturnType<typeof getStats>>) => {
        if (!res.ok) return
        const s = res.data
        // company facts (name, status, rating) are written from every answer; the case counts only from a complete one
        const facts = companyFactsPatch(s, res.meta?.fetchedAt)
        patchRecord(stir, { name: facts.name, meta: facts.meta })
        if (!(res.partial && res.partial.length > 0) && s.errors.length === 0) {
          statsOk = true
          patchMeta(stir, { cases: s.summary.total, ...orderCasesPatch(s.cases), winRate: winRate(s.summary.win, s.summary.lose) ?? undefined })
        }
      }
      const applyHearings = (res: Awaited<ReturnType<typeof getUpcomingHearings>>) => {
        if (res.ok) {
          hearingsOk = true
          // the WHOLE upcoming list goes to the registry (not just the first hearing); an empty list is never written
          // (the server used to answer «no hearings» when a court site did not respond)
          const hs = (res.data.hearings as unknown as Record<string, unknown>[]) || []
          if (hs.some((h) => h?.isoDate)) patchMeta(stir, hearingMetaPatch(hs))
        }
      }
      if (force) {
        applyStats(await getStats(stir, { force: true }).catch(() => ({ ok: false } as Awaited<ReturnType<typeof getStats>>)))
        applyHearings(await getUpcomingHearings(stir).catch(() => ({ ok: false } as Awaited<ReturnType<typeof getUpcomingHearings>>)))
      } else {
        const [stats, hearings] = await Promise.allSettled([getStats(stir), getUpcomingHearings(stir)])
        if (stats.status === 'fulfilled') applyStats(stats.value)
        if (hearings.status === 'fulfilled') applyHearings(hearings.value)
      }
    } catch {
      /* best-effort enrichment */
    } finally {
      setTick((t) => t + 1)
    }
    await ratingDone
    if (!statsOk && !hearingsOk) {
      throw new Error('enrichment failed: both sources unavailable')
    }
  }).current

  // Nothing is fetched on load: the cards show what the registry already holds. Work starts from a click —
  // the per-card refresh or the «Yangilash» button in the section head (AGENTS.md: loading never scrapes).
  const [refreshingAll, setRefreshingAll] = useState(false)
  const refreshAll = async (): Promise<void> => {
    if (refreshingAll) return
    const list = watched()
    if (list.length === 0) return
    setRefreshingAll(true)
    let ok = 0
    for (const w of list) {
      enrichedRef.current.delete(w.stir)
      try {
        await enrichCompany(w.stir, true)
        ok++
      } catch {
        /* counted below */
      }
    }
    setRefreshingAll(false)
    if (ok === list.length) toast.success(`${ok} ta kompaniya yangilandi`)
    else toast.warning(`${ok}/${list.length} kompaniya yangilandi`, { description: 'Qolganlarining manbalari javob bermadi.' })
  }

  /** Per-card refresh: forget the one-shot guard and re-enrich with fresh data. */
  const refreshCompany = (stir: string): Promise<void> => {
    enrichedRef.current.delete(stir)
    return enrichCompany(stir, true)
  }

  // The registry meta is the ONE source for hearings (enrichment writes the company's whole upcoming list there), so the
  // alert, the list and the «Barchasi» toggle always agree, and a failed / empty reload can never blank them out.
  // Only hearings that are still ahead count: a stale «next hearing» that has passed is not upcoming.
  const rowOf = (w: CompanyRecord, h: UpcomingHearing): HearingRow => ({ stir: w.stir, name: w.name, isoDate: h.iso, court: h.court, caseNumber: h.caseNumber, time: h.time, judge: h.judge })
  const byDate = (a: HearingRow, b: HearingRow) => a.isoDate.localeCompare(b.isoDate) || (a.time || '').localeCompare(b.time || '')

  /** EVERY upcoming hearing of every watched company */
  const upcomingAll = useMemo(() => items.flatMap((w) => futureUpcoming(w.meta).map((h) => rowOf(w, h))).sort(byDate), [items])
  /** each company's next hearing only (the collapsed list) */
  const nextPerCompany = useMemo(
    () => items.flatMap((w) => { const h = futureUpcoming(w.meta)[0]; return h ? [rowOf(w, h)] : [] }).sort(byDate),
    [items],
  )

  /** hearings within the next 7 days — all of them, several per company included */
  const alerts = useMemo(() => {
    const now = Date.now()
    return upcomingAll.filter((h) => { const d = daysUntilIso(h.isoDate, now); return d !== null && d <= 7 })
  }, [upcomingAll])

  /** the alert line: one entry per company and day («×2» when it has several that day) — the headline counts every hearing */
  const alertSummary = useMemo(() => {
    const groups = new Map<string, { row: HearingRow; n: number }>()
    for (const a of alerts) {
      const k = `${a.stir}|${a.isoDate}`
      const g = groups.get(k)
      if (g) g.n++
      else groups.set(k, { row: a, n: 1 })
    }
    return [...groups.values()]
  }, [alerts])

  // «Barchasi»: shows every upcoming hearing at once (from the cache) and refreshes them from the courts meanwhile.
  // A refresh that fails or comes back empty NEVER replaces what is cached — an empty answer can mean «the court site
  // did not answer», so only a non-empty list is written.
  const [showAll, setShowAll] = useState(false)
  const [loadingAll, setLoadingAll] = useState(false)

  const refreshHearings = async (): Promise<void> => {
    await Promise.all(
      watched().map(async (w) => {
        try {
          const res = await getUpcomingHearings(w.stir)
          if (!res.ok) return
          const hs = (res.data.hearings as unknown as Record<string, unknown>[]) || []
          if (hs.some((h) => h?.isoDate)) patchMeta(w.stir, hearingMetaPatch(hs))
        } catch {
          /* keep the cache */
        }
      }),
    )
  }

  const toggleAll = async () => {
    if (loadingAll) return
    if (showAll) {
      setShowAll(false)
      return
    }
    if (items.length === 0) return
    setShowAll(true) // instant, from the cache
    setLoadingAll(true)
    try {
      await refreshHearings()
    } finally {
      setLoadingAll(false)
    }
  }

  const shownRows = showAll ? upcomingAll : nextPerCompany

  const unwatch = (stir: string) => {
    setWatched(stir, undefined, false)
    toast.success('Kuzatuvdan olib tashlandi')
  }

  return (
    <div>
      <div className="hero" style={{ marginBottom: 0 }}>
        <div className="eyebrow">Koʻp kompaniyali monitoring</div>
        <h1>
          Kuzatuv <span className="g2">roʻyxati</span>
        </h1>
        <p>Belgilangan kompaniyalar bo&apos;yicha yaqinlashayotgan majlislar, yutuq va reyting · bir qarashda.</p>
      </div>


      {look === 'navy' && alerts.length > 0 && (
        <div className="alert warn" style={{ marginTop: 18 }}>
          <AlertTriangle />
          <div className="at">
            <b>{alerts.length} ta majlis 7 kun ichida</b>
            <p>
              {alertSummary
                .map(({ row: a, n }) => {
                  const [, m, d] = a.isoDate.split('-').map(Number)
                  return `${(a.name || a.stir).slice(0, 16)} · ${String(d).padStart(2, '0')} ${MONTHS[m - 1] ?? ''}${n > 1 ? ` ×${n}` : ''}`
                })
                .join(' · ')}
            </p>
          </div>
        </div>
      )}

      <div
        className="section-head sh-click"
        role="button"
        tabIndex={0}
        title="Barcha kuzatuvdagi kompaniyalar majlislarini koʻrsatish"
        onClick={() => void toggleAll()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && void toggleAll()}
      >
        <h2>Yaqinlashayotgan majlislar</h2>
        <span className="count">{shownRows.length}</span>
        <div className="sp" />
        <span className="faint sh-hint">
          {loadingAll ? (
            <><span className="spinner" style={{ width: 13, height: 13 }} />Yuklanmoqda…</>
          ) : showAll ? (
            <>Yaqinlarini koʻrsatish<ChevronDown style={{ transform: 'rotate(180deg)' }} /></>
          ) : (
            <>Barcha majlislar<ChevronDown /></>
          )}
        </span>
      </div>
      <div className={shownRows.length === 0 || look === 'navy' ? 'p-card rise-c' : 'rise-c'}>
        {shownRows.length === 0 ? (
          <EmptyBlock icon={<CalendarDays />} title="Majlis yoʻq" hint="Kuzatuvdagi kompaniyalar boʻyicha rejalashtirilgan majlis topilmadi." />
        ) : (
          <div className="datecards" style={{ flexDirection: 'column' }}>
            {shownRows.map((h, i) => {
              // Prototype: .now marks hearings inside the 7-day alert window
              const near = alerts.some((a) => a.stir === h.stir && a.isoDate === h.isoDate)
              return (
                <div key={`${h.stir}-${i}`} className={`datecard ${near ? 'now' : ''}`} onClick={() => openCompany(h.stir, { name: h.name }, 'hearings')}>
                  <DateTile iso={h.isoDate} near={near} />
                  <div className="dc-body">
                    {look === 'navy' ? (
                      <>
                        <b>{(h.name || h.stir).slice(0, 24)} · {h.court || 'Sud'}</b>
                        <span>
                          Ish {h.caseNumber || '-'}
                          {h.judge ? ` · ${h.judge}` : ''}
                        </span>
                      </>
                    ) : (
                      <>
                        <b>{h.name || h.stir}</b>
                        <span>
                          {h.court || 'Sud'}
                          {h.caseNumber ? ` · Ish ${h.caseNumber}` : ''}
                          {h.judge ? ` · ${h.judge}` : ''}
                        </span>
                      </>
                    )}
                  </div>
                  <HearingWhen iso={h.isoDate} time={h.time} />
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="section-head">
        <h2>Kuzatuvdagi kompaniyalar</h2>
        <button className="count" aria-pressed={view === 'own'} onClick={() => setView('own')} title="Kuzatuvdagi kompaniyalar">
          {items.length}
        </button>
        {/* the companies the bot's admin approved: a second pill next to the count, with its own list (nothing is scraped for them until the person starts it) */}
        <button className="count" aria-pressed={view === 'telegram'} onClick={() => setView('telegram')} title="Botda admin tasdiqlagan kompaniyalar">
          Telegram orqali kuzatilayotgan · {tg.entries.length}
        </button>
        <div className="sp" />
        <button className={`btn ${look === 'navy' ? 'btn-outline' : 'btn-ghost'} btn-sm`} onClick={() => void refreshAll()} disabled={refreshingAll || items.length === 0}>
          {refreshingAll ? <span className="spinner" style={{ width: 13, height: 13 }} /> : <RefreshCw />}
          <span>Yangilash</span>
        </button>
        <button
          className={`btn ${look === 'navy' ? 'btn-outline' : 'btn-primary'} btn-sm`}
          onClick={() => {
            setCommandPurpose('add')
            setCommandOpen(true)
          }}
        >
          <Plus />
          <span>Kompaniya qoʻshish</span>
        </button>
      </div>
      {view === 'telegram' ? (
        <div className="ccards">
          {tg.entries.map((e) => (
            <TelegramCard
              key={e.tin}
              e={e}
              onRemove={(tin) => void tg.remove(tin).then((err) => (err ? toast.error(err) : toast.success('Telegram kuzatuvidan olib tashlandi', { description: 'Ilovada oʻqilgan maʼlumotlari saqlanadi' })))}
            />
          ))}
          {tg.entries.length === 0 && (
            <div className="empty" style={{ gridColumn: '1/-1' }}>
              <div className="ico">
                <Eye />
              </div>
              <h3>Telegram orqali kuzatilayotgan kompaniya yoʻq</h3>
              <p>Botda kompaniya ekranidagi «Kuzatuvga olish» tugmasi admin tasdiqlagach, kompaniya shu yerga tushadi. Ilova uni oʻzi oʻqimaydi.</p>
            </div>
          )}
        </div>
      ) : (
      <div className="ccards">
        {items.length > 0 && (
          <div className="ccards-head">
            <span>Kompaniya</span>
            <span>Reyting</span>
            <span>Keyingi majlis</span>
          </div>
        )}
        {items.map((c) => (
          <RemovableCard key={c.stir} rec={c} onUnwatch={unwatch} onRefresh={refreshCompany} />
        ))}
        {items.length === 0 && (
          <div className="empty" style={{ gridColumn: '1/-1' }}>
            <div className="ico">
              <Eye />
            </div>
            <h3>Kuzatuv roʻyxati boʻsh</h3>
            <p>Kompaniya ish maydonida «Kuzatish» tugmasi orqali qoʻshiladi.</p>
          </div>
        )}
      </div>
      )}
      {items.length > 0 ? <SharedOpponentsCard /> : null}
      {items.length > 0 ? <DataGapsCard /> : null}
    </div>
  )
}
