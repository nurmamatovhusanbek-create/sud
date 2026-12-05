'use client'

/**
 * Qarorlar › «Avtomatik yuklash jadvali»: the order files downloaded BY ITSELF in runs with rests (for example 400 orders, then a 30-minute rest), so a list of
 * thousands is worked through over hours without one endless crawl. Off until the person switches it on; the rules and the reasons are in `core/orders-schedule`.
 * The card only asks the server for its state while it is open.
 */

import { useEffect, useRef, useState } from 'react'
import { OfsLead, OfsMore } from './ofs-parts'
import { useDismiss } from '@/hooks/use-dismiss'
import { Pause, Play, RotateCcw } from 'lucide-react'
import { SelectField } from '@/components/ui-custom/select-field'
import { toast } from '@/lib/notify'
import { useDownloadSchedule } from '@/hooks/use-download-schedule'
import { DEFAULT_SCHEDULE, estimateSchedule, SCHEDULE_LIMITS, SCHEDULE_PRESETS, SECONDS_PER_ORDER, type ScheduleConfig, type SchedulePhase } from '@/core/orders-schedule'

const PHASE_LABEL: Record<SchedulePhase, string> = { off: 'Oʻchiq', waiting: 'Kutmoqda', running: 'Yuklamoqda', resting: 'Dam olmoqda', blocked: 'Toʻxtatilgan', finished: 'Tugadi' }
const TYPES: Array<[string, string]> = [['', 'Hamma ish turlari'], ['ECONOMIC', 'Iqtisodiy'], ['CIVIL', 'Fuqarolik'], ['ADMINISTRATIVE', 'Maʼmuriy']]
const INSTANCES: Array<[string, string]> = [['', 'Hamma instansiyalar'], ['FIRST', 'Birinchi'], ['APPEAL', 'Apellyatsiya'], ['CASSATION', 'Kassatsiya'], ['INSPECTION', 'Taftish']]

const clock = (ms: number): string => new Date(ms).toLocaleString('uz-UZ', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hour12: false })
const hours = (h: number): string => (h < 1 ? `${Math.round(h * 60)} daqiqa` : h < 48 ? `${h} soat` : `${Math.round((h / 24) * 10) / 10} kun`)

export function OrderSchedule() {
  const [open, setOpen] = useState(false)
  const sch = useDownloadSchedule(open)
  const [draft, setDraft] = useState<ScheduleConfig>(DEFAULT_SCHEDULE)
  const [dirty, setDirty] = useState(false)
  const view = sch.view
  useEffect(() => {
    if (view && !dirty) setDraft(view.config)
  }, [view, dirty])

  const set = <K extends keyof ScheduleConfig>(k: K, v: ScheduleConfig[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    setDirty(true)
  }
  const num = (k: 'perRun' | 'maxRunMinutes' | 'restMinutes', label: string, hint: string) => (
    <label className="ofs-field ofs-short">
      <span className="ofs-label">{label}</span>
      <span className="f-search">
        <input type="number" inputMode="numeric" min={SCHEDULE_LIMITS[k][0]} max={SCHEDULE_LIMITS[k][1]} value={draft[k]} onChange={(e) => set(k, Number(e.target.value))} />
      </span>
      <span className="faint ofs-fh">{hint}</span>
    </label>
  )
  const save = async (enabled: boolean) => {
    const ok = await sch.save({ ...draft, enabled })
    if (ok) {
      setDirty(false)
      toast.success(enabled ? 'Jadval yoqildi' : 'Jadval saqlandi' + (draft.enabled && !enabled ? ' (oʻchirildi)' : ''))
    }
  }

  const st = view?.state
  const on = !!view?.config.enabled
  const est = estimateSchedule(draft, st?.pending ?? 0)
  const card = useRef<HTMLDetailsElement>(null)
  // a press elsewhere closes the card, unless unsaved changes are in it or a run is going
  useDismiss(open, card, () => setOpen(false), { keep: dirty || st?.phase === 'running', ignoreDialogs: true })

  return (
    <details ref={card} className="dw-orders-empty ofs" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>Avtomatik yuklash jadvali{on && st ? ` · ${PHASE_LABEL[st.phase].toLowerCase()}` : ''}</summary>
      <div className="ofs-body">
        <OfsLead
          more={
            <>
              <p>
                Sayt tez-tez soʻrovlarni bloklaydi va captcha rad etgach 30 daqiqa dam oladi, shuning uchun dam kamida 30 daqiqa boʻlsin. Yurish muammo bilan tugasa, keyingi dam ikki barobar uzayadi; 3 ta yomon yurishdan keyin jadval oʻzi
                toʻxtaydi.
              </p>
              <p>Jadval yoqilgan paytda ilova oʻzini oʻchirmaydi (brauzer yopiq boʻlsa ham ishlayveradi); qoʻlda yuklash boshlansa, jadval kutadi.</p>
            </>
          }
        >
          Fayllar toʻxtovsiz emas, <b>yurishlar</b> bilan yuklanadi: bir yurishda koʻpi bilan {draft.perRun} ta qaror ({draft.maxRunMinutes} daqiqadan oshmaydi), keyin {draft.restMinutes} daqiqa dam.
        </OfsLead>

        <div className="ofs-presets" role="group" aria-label="Tayyor sozlamalar">
          {SCHEDULE_PRESETS.map((p) => {
            const active = draft.perRun === p.perRun && draft.maxRunMinutes === p.maxRunMinutes && draft.restMinutes === p.restMinutes
            return (
              <button key={p.key} className={`btn btn-xs ${active ? 'btn-primary' : 'btn-outline'}`} onClick={() => { setDraft((d) => ({ ...d, perRun: p.perRun, maxRunMinutes: p.maxRunMinutes, restMinutes: p.restMinutes })); setDirty(true) }} title={`${p.perRun} ta, ${p.maxRunMinutes} daqiqagacha, ${p.restMinutes} daqiqa dam: ${p.hint}`}>
                {p.label}
              </button>
            )
          })}
        </div>

        <div className="ofs-grid">
          {num('perRun', 'Bir yurishda (ta)', 'koʻpi bilan shuncha qaror')}
          {num('maxRunMinutes', 'Yurish davomiyligi (daqiqa)', 'shundan oshsa yurish tugaydi')}
          {num('restMinutes', 'Yurishlar orasida dam (daqiqa)', 'kamida 30 tavsiya')}
          <label className="ofs-field ofs-short">
            <span className="ofs-label">Kunlik soat: dan</span>
            <span className="f-search"><input type="time" value={draft.dailyFrom} onChange={(e) => set('dailyFrom', e.target.value)} /></span>
            <span className="faint ofs-fh">boʻsh = istalgan vaqt</span>
          </label>
          <label className="ofs-field ofs-short">
            <span className="ofs-label">Kunlik soat: gacha</span>
            <span className="f-search"><input type="time" value={draft.dailyTo} onChange={(e) => set('dailyTo', e.target.value)} /></span>
            <span className="faint ofs-fh">masalan 22:00 – 07:00: tunda</span>
          </label>
          <label className="ofs-field ofs-short">
            <span className="ofs-label">Ish turi</span>
            <SelectField size="tall" value={draft.courtType} ariaLabel="Ish turi" onChange={(v) => set('courtType', v as ScheduleConfig['courtType'])}>
              {TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </SelectField>
          </label>
          <label className="ofs-field">
            <span className="ofs-label">Instansiya</span>
            <SelectField size="tall" value={draft.instance} ariaLabel="Instansiya" onChange={(v) => set('instance', v as ScheduleConfig['instance'])}>
              {INSTANCES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </SelectField>
          </label>
        </div>

        <label className="ofs-set ofs-set--check">
          <span className="ofs-set-l">Ilova ochilganda ham oʻzi davom etsin</span>
          <input type="checkbox" checked={draft.resumeOnLaunch} onChange={(e) => set('resumeOnLaunch', e.target.checked)} />
        </label>
        <OfsMore>Belgilanmasa, ilova ochilgach jadval «Hozir boshlash» bosilguncha kutadi.</OfsMore>

        <div className="ofs-result ofs-estimate">
          Taxmin ({'≈'}{SECONDS_PER_ORDER} soniya har bir qaror uchun): bir yurish {'≈'}{est.runMinutes} daqiqa ({est.perRunReal} ta), sutkasiga {'≈'}{est.perDay} ta
          {st?.pending ? ` · yuklanmagan ${st.pending} ta ≈ ${est.runs} yurish, ${hours(est.totalHours)}` : ''}.
        </div>

        <div className="ofs-actions">
          <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {on ? (
              <button className="btn btn-outline" onClick={() => void save(false)} title="Jadvalni oʻchiradi; ketayotgan yurish hozirgi qarordan keyin tugaydi">
                <Pause />
                <span>Oʻchirish</span>
              </button>
            ) : (
              <button className="btn btn-primary" onClick={() => void save(true)} title="Sozlamalarni saqlab, jadvalni yoqadi">
                <Play />
                <span>Yoqish</span>
              </button>
            )}
            {dirty && (
              <button className="btn btn-outline" onClick={() => void save(on)}>
                Saqlash
              </button>
            )}
          </span>
          <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {on && st && (st.phase === 'resting' || st.phase === 'waiting' || st.phase === 'finished') && (
              <button className="btn btn-ghost btn-xs" onClick={() => void sch.now()} title="Damni tugatib, keyingi yurishni hozir boshlaydi">
                Hozir boshlash
              </button>
            )}
            {st?.phase === 'blocked' && (
              <button className="btn btn-primary btn-xs" onClick={() => void sch.reset()}>
                <RotateCcw />
                <span>Qayta boshlash</span>
              </button>
            )}
          </span>
        </div>
        {sch.error && <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>{sch.error}</div>}

        {on && st && (
          <div className="ofs-status" role="status">
            <b>{PHASE_LABEL[st.phase]}</b>
            <span>{st.note}</span>
            {st.phase === 'running' && st.runUntil > 0 && <span>· {clock(st.runUntil)} gacha</span>}
            {(st.phase === 'resting' || st.phase === 'waiting') && st.nextRunAt > 0 && <span>· keyingi yurish {clock(st.nextRunAt)}</span>}
            <span className="faint" style={{ marginLeft: 'auto' }}>
              {st.runs} yurish · {st.okTotal} ta yuklandi{st.skipped ? ` · ${st.skipped} ta vaqtincha oʻtkazildi` : ''}
            </span>
          </div>
        )}
        {on && st?.last && (
          <div className="faint ofs-hint">
            Oxirgi yurish ({clock(st.last.at)}): {st.last.ok} ta yuklandi, {st.last.problems} tasida muammo, {st.last.minutes} daqiqa{st.last.bad ? ' · muammo bilan tugadi' : ''}
            {st.last.note ? `. ${st.last.note}` : ''}
          </div>
        )}
      </div>
    </details>
  )
}
