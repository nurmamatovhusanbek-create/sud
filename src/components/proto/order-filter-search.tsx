'use client'

/**
 * Qarorlar › «Saytdan filtr boʻyicha olish»: choose what the site's own form lets you choose (court type, court, dates, instance), and the app reads that list into the order
 * records (a server job, one page every few seconds). The orders then appear as «Yuklanmagan»; their files are fetched with the normal «Barchasini yuklash».
 * Replaces saving a HAR just to get the RECORDS (the list needs no captcha). Nothing starts by itself.
 */

import { useEffect, useState } from 'react'
import { Loader2, Search, X } from 'lucide-react'
import { SelectField } from '@/components/ui-custom/select-field'
import { toast } from '@/lib/notify'
import { useCourts, useFilterSearch } from '@/hooks/use-filter-search'
import { FILTER_MAX_PAGES, type FilterSearch } from '@/core/public-orders'

const TYPES: Array<{ key: FilterSearch['courtType']; label: string }> = [
  { key: 'ECONOMIC', label: 'Iqtisodiy' },
  { key: 'CIVIL', label: 'Fuqarolik' },
  { key: 'ADMINISTRATIVE', label: 'Maʼmuriy' },
]
const INSTANCES: Array<{ key: string; label: string }> = [
  { key: '', label: 'Barcha instansiyalar' },
  { key: 'FIRST', label: 'Birinchi' },
  { key: 'APPEAL', label: 'Apellyatsiya' },
  { key: 'CASSATION', label: 'Kassatsiya' },
  { key: 'CASSATION_REPEATED', label: 'Takroriy kassatsiya' },
  { key: 'INSPECTION', label: 'Taftish' },
]

export function OrderFilterSearch({ onChanged }: { onChanged: (added: number) => void }) {
  const [type, setType] = useState<FilterSearch['courtType']>('ECONOMIC')
  const [courtId, setCourtId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [instance, setInstance] = useState('')
  const [movable, setMovable] = useState(false)
  const [open, setOpen] = useState(false)
  const s = useFilterSearch((end) => {
    onChanged(end.added)
    if (end.phase === 'error') toast.error(end.note || 'Qidiruv toʻxtadi')
    else toast.success(`${end.added} ta yangi qaror yozuvi qoʻshildi`, { description: `${end.rows} qator oʻqildi${end.note ? `. ${end.note}` : ''}. Yangilari «Yuklanmagan» da.`, duration: 10000 })
  })

  // the court dictionary of the chosen type, read when the panel is opened (never on page load); a new type forgets the chosen court
  const courts = useCourts(type, open)
  useEffect(() => setCourtId(''), [type])

  const go = async () => {
    const err = await s.start({ courtType: type, courtId: courtId || undefined, startDate: from || undefined, endDate: to || undefined, instance: (instance || undefined) as FilterSearch['instance'], movable: movable || undefined })
    if (err) toast.error(err)
  }
  const st = s.state
  const busy = !!s.running

  return (
    <details className="dw-orders-empty" style={{ margin: '0 0 10px', display: 'grid', gap: 8, textAlign: 'left' }} open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Saytdan filtr boʻyicha olish</summary>
      <p className="faint" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '6px 0' }}>
        public.sud.uz dagi filtr bilan bir xil soʻrov: ilova sahifa-sahifa (har sahifada 100 qator, har 10 soniyada bittasi, eng koʻpi {FILTER_MAX_PAGES} sahifa) oʻqib, topilgan qarorlar yozuvini qoʻshadi. Fayllar bu bosqichda yuklanmaydi: yangi qarorlar
        «Yuklanmagan» boʻlimida chiqadi, fayllarni «Barchasini yuklash» bilan olasiz. HAR kerak emas.
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <SelectField value={type} onChange={(v) => setType(v as FilterSearch['courtType'])} ariaLabel="Sud turi">
          {TYPES.map((t) => (
            <option key={t.key} value={t.key}>{t.label}</option>
          ))}
        </SelectField>
        {courts && courts.length > 0 ? (
          <SelectField value={courtId} onChange={setCourtId} ariaLabel="Sud">
            <option value="">Barcha sudlar</option>
            {courts.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </SelectField>
        ) : (
          <input className="f-search" style={{ width: 300 }} placeholder="Sud ID (ixtiyoriy, uuid)" value={courtId} onChange={(e) => setCourtId(e.target.value.trim())} aria-label="Sud identifikatori" />
        )}
        <SelectField value={instance} onChange={setInstance} ariaLabel="Instansiya">
          {INSTANCES.map((i) => (
            <option key={i.key} value={i.key}>{i.label}</option>
          ))}
        </SelectField>
        <label className="faint" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
          dan <input type="date" className="f-search" style={{ width: 150 }} value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="faint" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
          gacha <input type="date" className="f-search" style={{ width: 150 }} value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label className="faint" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
          <input type="checkbox" checked={movable} onChange={(e) => setMovable(e.target.checked)} /> koʻchar mulk
        </label>
        {busy ? (
          <button className="btn btn-outline btn-sm" onClick={() => void s.stop()} title="Hozirgi sahifadan keyin toʻxtaydi">
            <X />
            <span>Toʻxtatish</span>
          </button>
        ) : (
          <button className="btn btn-primary btn-sm" onClick={() => void go()}>
            <Search />
            <span>Qidirish va qoʻshish</span>
          </button>
        )}
      </div>
      {st && st.phase !== 'idle' && (
        <div style={{ fontSize: 12.5, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }} role="status">
          {busy && <Loader2 className="spin" />}
          <span>
            {busy ? 'Oʻqilmoqda' : st.phase === 'error' ? 'Toʻxtadi' : st.phase === 'stopped' ? 'Toʻxtatildi' : 'Tugadi'}: sahifa {st.page}
            {st.pages ? `/${st.pages}` : ''} · {st.rows}
            {st.total ? `/${st.total}` : ''} qator · <b>{st.added} ta yangi</b>
          </span>
          {st.note && <span style={{ color: st.phase === 'error' ? 'var(--neg-text)' : undefined }}>{st.note}</span>}
          {!busy && (
            <button className="btn btn-outline btn-xs" onClick={() => void s.clear()}>
              Yopish
            </button>
          )}
        </div>
      )}
    </details>
  )
}
