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
import { useFilterCatalog, useFilterProbe, useFilterSearch, useJudges } from '@/hooks/use-filter-search'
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
  const [categoryId, setCategoryId] = useState('')
  const [documentTypeId, setDocumentTypeId] = useState('')
  const [judgeId, setJudgeId] = useState('')
  const [movable, setMovable] = useState(false)
  const [open, setOpen] = useState(false)
  const s = useFilterSearch((end) => {
    onChanged(end.added)
    if (end.phase === 'error') toast.error(end.note || 'Qidiruv toʻxtadi')
    else toast.success(`${end.added} ta yangi qaror yozuvi qoʻshildi`, { description: `${end.rows} qator oʻqildi${end.note ? `. ${end.note}` : ''}. Yangilari «Yuklanmagan» da.`, duration: 10000 })
  })

  // the site's dictionaries for the chosen type, read when the panel is opened (never on page load); a new type forgets what was chosen from them
  const cat = useFilterCatalog(type, open)
  const judges = useJudges(type, courtId)
  const probe = useFilterProbe()
  useEffect(() => {
    setCourtId('')
    setCategoryId('')
    setDocumentTypeId('')
    setJudgeId('')
  }, [type])
  useEffect(() => setJudgeId(''), [courtId])

  const go = async () => {
    const err = await s.start({ courtType: type, courtId: courtId || undefined, startDate: from || undefined, endDate: to || undefined, instance: (instance || undefined) as FilterSearch['instance'], categoryId: categoryId || undefined, documentTypeId: documentTypeId || undefined, judgeId: judgeId || undefined, movable: movable || undefined })
    if (err) toast.error(err)
  }
  const st = s.state
  const busy = !!s.running

  return (
    <details className="dw-orders-empty ofs" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>Saytdan filtr boʻyicha olish</summary>
      <p className="faint ofs-hint">
        public.sud.uz dagi filtr bilan bir xil soʻrov: ilova sahifa-sahifa (100 qator, har 10 soniyada bitta sahifa, eng koʻpi {FILTER_MAX_PAGES} sahifa) oʻqib, topilgan qarorlar yozuvini qoʻshadi. Fayllar bu bosqichda yuklanmaydi: yangi
        qarorlar «Yuklanmagan» boʻlimida chiqadi, fayllarni «Barchasini yuklash» bilan olasiz.
      </p>
      <div className="ofs-grid">
        <label className="ofs-field">
          <span className="ofs-l">Sud turi</span>
          <SelectField value={type} onChange={(v) => setType(v as FilterSearch['courtType'])} ariaLabel="Sud turi">
            {TYPES.map((t) => (
              <option key={t.key} value={t.key}>{t.label}</option>
            ))}
          </SelectField>
        </label>
        <label className="ofs-field">
          <span className="ofs-l">Sud</span>
          {cat && cat.courts.length > 0 ? (
            <SelectField value={courtId} onChange={setCourtId} ariaLabel="Sud">
              <option value="">Barcha sudlar</option>
              {cat.courts.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </SelectField>
          ) : (
            <span className="f-search">
              <input placeholder={cat ? 'Sud ID (uuid), ixtiyoriy' : 'Yuklanmoqda…'} value={courtId} onChange={(e) => setCourtId(e.target.value.trim())} aria-label="Sud identifikatori" disabled={!cat} />
            </span>
          )}
        </label>
        <label className="ofs-field">
          <span className="ofs-l">Instansiya</span>
          <SelectField value={instance} onChange={setInstance} ariaLabel="Instansiya">
            {INSTANCES.map((i) => (
              <option key={i.key} value={i.key}>{i.label}</option>
            ))}
          </SelectField>
        </label>
        {cat && cat.categories.length > 0 && (
          <label className="ofs-field">
            <span className="ofs-l">Kategoriya</span>
            <SelectField value={categoryId} onChange={setCategoryId} ariaLabel="Kategoriya">
              <option value="">Barcha kategoriyalar</option>
              {cat.categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </SelectField>
          </label>
        )}
        {cat && cat.documentTypes.length > 0 && (
          <label className="ofs-field">
            <span className="ofs-l">Hujjat turi</span>
            <SelectField value={documentTypeId} onChange={setDocumentTypeId} ariaLabel="Hujjat turi">
              <option value="">Barcha hujjat turlari</option>
              {cat.documentTypes.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </SelectField>
          </label>
        )}
        {courtId && judges && judges.length > 0 && (
          <label className="ofs-field">
            <span className="ofs-l">Sudya</span>
            <SelectField value={judgeId} onChange={setJudgeId} ariaLabel="Sudya">
              <option value="">Barcha sudyalar</option>
              {judges.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </SelectField>
          </label>
        )}
        <label className="ofs-field">
          <span className="ofs-l">Sanadan</span>
          <span className="f-search"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Boshlanish sanasi" /></span>
        </label>
        <label className="ofs-field">
          <span className="ofs-l">Sanagacha</span>
          <span className="f-search"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Tugash sanasi" /></span>
        </label>
        <div className="ofs-field">
          <span className="ofs-l">Qoʻshimcha</span>
          <label className="ofs-check">
            <input type="checkbox" checked={movable} onChange={(e) => setMovable(e.target.checked)} /> koʻchar mulk
          </label>
        </div>
      </div>
      {open && !cat && <div className="faint ofs-note">Filtrlar saytdan olinmoqda… (birinchi marta taxminan yarim daqiqa, keyin bir hafta saqlanadi)</div>}
      {cat && Object.keys(cat.errors).length > 0 && (
        <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>
          Saytning baʼzi roʻyxatlarini oʻqib boʻlmadi ({Object.entries(cat.errors).map(([k, v]) => `${k}: ${v}`).join(' · ')}). Qidirish baribir ishlaydi: kerakli identifikatorni qoʻlda kiritish mumkin.
        </div>
      )}
      <div className="ofs-actions">
        {busy ? (
          <button className="btn btn-outline" onClick={() => void s.stop()} title="Hozirgi sahifadan keyin toʻxtaydi">
            <X />
            <span>Toʻxtatish</span>
          </button>
        ) : (
          <button className="btn btn-primary" onClick={() => void go()}>
            <Search />
            <span>Qidirish va qoʻshish</span>
          </button>
        )}
        <button className="btn btn-ghost btn-xs" disabled={probe.busy} onClick={() => (probe.text ? probe.clear() : void probe.run(type))} title="Saytning filtr roʻyxatlari qanday tuzilganini koʻrsatadi (diagnostika)">
          {probe.busy ? <Loader2 className="spin" /> : null}
          <span>{probe.text ? 'Diagnostikani yopish' : 'Filtrlar tuzilishini koʻrsatish'}</span>
        </button>
      </div>
      {st && st.phase !== 'idle' && (
        <div className="ofs-status" role="status">
          {busy && <Loader2 className="spin" />}
          <span>
            {busy ? 'Oʻqilmoqda' : st.phase === 'error' ? 'Toʻxtadi' : st.phase === 'stopped' ? 'Toʻxtatildi' : 'Tugadi'}: sahifa {st.page}
            {st.pages ? `/${st.pages}` : ''} · {st.rows}
            {st.total ? `/${st.total}` : ''} qator · <b>{st.added} ta yangi</b>
          </span>
          {st.note && <span style={{ color: st.phase === 'error' ? 'var(--neg-text)' : undefined }}>{st.note}</span>}
          {!busy && (
            <button className="btn btn-outline btn-xs" style={{ marginLeft: 'auto' }} onClick={() => void s.clear()}>
              Yopish
            </button>
          )}
        </div>
      )}
      {probe.text && <pre className="mono ofs-probe">{probe.text}</pre>}
    </details>
  )
}
