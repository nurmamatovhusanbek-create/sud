'use client'

/**
 * Qarorlar › «Saytdan filtr boʻyicha olish»: choose what the site's own form lets you choose (court type, court, dates, instance), and the app reads that list into the order
 * records (a server job, one page every few seconds). The orders then appear as «Yuklanmagan»; their files are fetched with the normal «Barchasini yuklash».
 * Replaces saving a HAR just to get the RECORDS (the list needs no captcha). Nothing starts by itself.
 */

import { useEffect, useState } from 'react'
import { Loader2, Pause, Play, Search } from 'lucide-react'
import { SearchSelect } from '@/components/ui-custom/search-select'
import { SelectField } from '@/components/ui-custom/select-field'
import { toast } from '@/lib/notify'
import { useFilterCatalog, useFilterProbe, useFilterSearch, useJudges } from '@/hooks/use-filter-search'
import { filterKey, FILTER_MAX_PAGES, type FilterSearch } from '@/core/public-orders'

/** a saved search in a few words (what the person will recognise) */
function describeFilter(f: FilterSearch): string {
  const type = TYPES.find((t) => t.key === f.courtType)?.label ?? f.courtType
  const bits = [type, f.instance ? (INSTANCES.find((i) => i.key === f.instance)?.label ?? f.instance) : '', f.startDate || f.endDate ? `${f.startDate ?? '…'} – ${f.endDate ?? '…'}` : '', f.courtId ? 'tanlangan sud' : '', f.categoryId ? 'kategoriya' : '', f.documentTypeId ? 'hujjat turi' : '', f.judgeId ? 'sudya' : '', f.movable ? 'koʻchar mulk' : '']
  return bits.filter(Boolean).join(' · ')
}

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
  const cat = useFilterCatalog(type, instance, open)
  const judges = useJudges(type, instance, courtId)
  const probe = useFilterProbe()
  useEffect(() => {
    // the lists differ by type AND by instance (an appeal has its own courts and kinds of decision): what was chosen from them is forgotten
    setCourtId('')
    setCategoryId('')
    setDocumentTypeId('')
    setJudgeId('')
  }, [type, instance])
  useEffect(() => setJudgeId(''), [courtId])

  const formFilter: FilterSearch = { courtType: type, courtId: courtId || undefined, startDate: from || undefined, endDate: to || undefined, instance: (instance || undefined) as FilterSearch['instance'], categoryId: categoryId || undefined, documentTypeId: documentTypeId || undefined, judgeId: judgeId || undefined, movable: movable || undefined }
  const go = async () => {
    const err = await s.start(formFilter)
    if (err) toast.error(err)
  }
  const st = s.state
  const busy = !!s.running
  // every paused, cut-off or capped search keeps its OWN place on the server (per type, instance, court, dates…; even across a restart)
  const saved = st?.saved ?? []
  const here = saved.find((p) => p.key === filterKey(formFilter))
    const resumable = !busy && !!here
  const goOn = async (f?: FilterSearch) => {
    const err = await s.resume(f ?? formFilter)
    if (err) toast.error(err)
  }

  return (
    <details className="dw-orders-empty ofs" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>Saytdan filtr boʻyicha olish</summary>
      <div className="ofs-body">
      <p className="faint ofs-hint">
        public.sud.uz dagi filtr bilan bir xil soʻrov: ilova sahifa-sahifa (100 qator, har 10 soniyada bitta sahifa, bir yurishda eng koʻpi {FILTER_MAX_PAGES} sahifa) oʻqib, topilgan qarorlar yozuvini qoʻshadi. «Pauza» darhol
        toʻxtatadi, «Davom ettirish» toʻxtagan sahifadan davom etadi (dastur oʻchsa ham joy saqlanadi). Fayllar bu bosqichda yuklanmaydi: yangi qarorlar «Yuklanmagan» boʻlimida chiqadi, fayllarni «Barchasini yuklash» bilan olasiz.
        Sud, kategoriya, hujjat turi va sudyalar roʻyxati instansiyaga qarab oʻzgaradi: avval instansiyani tanlang.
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
          <span className="ofs-l">Instansiya</span>
          <SelectField value={instance} onChange={setInstance} ariaLabel="Instansiya">
            {INSTANCES.map((i) => (
              <option key={i.key} value={i.key}>{i.label}</option>
            ))}
          </SelectField>
        </label>
        <div className="ofs-field">
          <span className="ofs-l">Sud</span>
          {cat && cat.courts.length > 0 ? (
            <SearchSelect value={courtId} onChange={setCourtId} options={cat.courts.map((c) => ({ value: c.id, label: c.name }))} allLabel="Barcha sudlar" ariaLabel="Sud" placeholder="Sud nomini yozing…" />
          ) : (
            <span className="f-search">
              <input placeholder={cat ? 'Sud ID (uuid), ixtiyoriy' : 'Yuklanmoqda…'} value={courtId} onChange={(e) => setCourtId(e.target.value.trim())} aria-label="Sud identifikatori" disabled={!cat} />
            </span>
          )}
        </div>
        {cat && cat.categories.length > 0 && (
          <div className="ofs-field">
            <span className="ofs-l">Kategoriya</span>
            <SearchSelect value={categoryId} onChange={setCategoryId} options={cat.categories.map((c) => ({ value: c.id, label: c.name }))} allLabel="Barcha kategoriyalar" ariaLabel="Kategoriya" placeholder="Kategoriyani yozing…" />
          </div>
        )}
        {cat && cat.documentTypes.length > 0 && (
          <div className="ofs-field">
            <span className="ofs-l">Hujjat turi</span>
            <SearchSelect value={documentTypeId} onChange={setDocumentTypeId} options={cat.documentTypes.map((c) => ({ value: c.id, label: c.name }))} allLabel="Barcha hujjat turlari" ariaLabel="Hujjat turi" placeholder="Hujjat turini yozing…" />
          </div>
        )}
        {courtId && (
          <div className="ofs-field">
            <span className="ofs-l">Sudya</span>
            {judges === null ? (
              <span className="faint ofs-wait">Sudyalar olinmoqda…</span>
            ) : (
              <SearchSelect value={judgeId} onChange={setJudgeId} options={judges.map((c) => ({ value: c.id, label: c.name }))} allLabel="Barcha sudyalar" ariaLabel="Sudya" placeholder="Sudya ismini yozing…" />
            )}
          </div>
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
          Saytning baʼzi roʻyxatlarini oʻqib boʻlmadi ({Object.entries(cat.errors).map(([k, v]) => `${k}: ${v}`).join(' · ')}). Qidirish baribir ishlaydi: sudning identifikatorini qoʻlda kiritish mumkin.
        </div>
      )}
      <div className="ofs-actions">
        {busy ? (
          <button className="btn btn-outline" onClick={() => void s.stop()} title="Darhol toʻxtaydi; oʻqilgani saqlanadi va keyin shu sahifadan davom ettirish mumkin">
            <Pause />
            <span>Pauza</span>
          </button>
        ) : (
          <>
            {resumable && (
              <button className="btn btn-primary" onClick={() => void goOn()} title="Toʻxtagan joyidan davom etadi; oʻqilgan sahifalar qayta soʻralmaydi">
                <Play />
                <span>Davom ettirish ({(here?.next ?? 0) + 1}-sahifadan)</span>
              </button>
            )}
            <button className={resumable ? 'btn btn-outline' : 'btn btn-primary'} onClick={() => void go()} title={resumable ? 'Shu qidiruvni birinchi sahifadan qayta boshlaydi' : undefined}>
              <Search />
              <span>{resumable ? 'Boshidan' : 'Qidirish va qoʻshish'}</span>
            </button>
          </>
        )}
        {cat && (Object.keys(cat.errors).length > 0 || cat.courts.length === 0) && (
          <button className="btn btn-ghost btn-xs" disabled={probe.busy} onClick={() => (probe.text ? probe.clear() : void probe.run(type, instance))} title="Saytning roʻyxatlari nega oʻqilmaganini koʻrsatadi (taxminan yarim daqiqa)">
            {probe.busy ? <Loader2 className="spin" /> : null}
            <span>{probe.busy ? 'Tekshirilmoqda (~30 soniya)…' : probe.text ? 'Yopish' : 'Nega oʻqilmadi?'}</span>
          </button>
        )}
      </div>
      {st && st.phase !== 'idle' && (
        <div className="ofs-status" role="status">
          {busy && <Loader2 className="spin" />}
          <span>
            {busy ? 'Oʻqilmoqda' : st.phase === 'error' ? 'Xato' : st.phase === 'stopped' ? 'Pauzada' : st.resumeFrom !== null ? 'Toʻxtadi' : 'Tugadi'}: {st.page} sahifa oʻqildi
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
      {!busy && (saved.length > 0) && (
        <div className="ofs-saved" aria-label="Saqlangan qidiruvlar">
          <div className="faint">Saqlangan qidiruvlar (har biri oʻz sahifasidan davom etadi)</div>
          {saved.map((p) => (
            <div className="ofs-saved-row" key={p.key}>
              <span>
                {describeFilter(p.filter)} · <b>{p.next + 1}-sahifadan</b>
                {p.pages ? ` (${p.pages} dan)` : ''} · {p.added} ta yangi
              </span>
              {p !== here && (
                <button className="btn btn-outline btn-xs" onClick={() => void goOn(p.filter)} title="Shu qidiruvni saqlangan sahifadan davom ettiradi">
                  Davom
                </button>
              )}
              <button className="btn btn-ghost btn-xs" onClick={() => void s.forget(p.key)} title="Saqlangan joyni unutadi (yozuvlar qoladi)">
                Unutish
              </button>
            </div>
          ))}
        </div>
      )}
      {probe.text && <pre className="mono ofs-probe">{probe.text}</pre>}
      </div>
    </details>
  )
}
