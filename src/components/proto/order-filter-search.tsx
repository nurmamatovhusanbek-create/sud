'use client'

/**
 * Qarorlar › «Saytdan filtr boʻyicha olish»: choose what the site's own form lets you choose (court type, court, dates, instance), and the app reads that list into the order
 * records (a server job, one page every few seconds). The orders then appear as «Yuklanmagan»; their files are fetched with the normal «Barchasini yuklash».
 * Replaces saving a HAR just to get the RECORDS (the list needs no captcha). Nothing starts by itself.
 */

import { useEffect, useRef, useState } from 'react'
import { formatDmy } from '@/core/dates'
import { OfsLead } from './ofs-parts'
import { useDismiss } from '@/hooks/use-dismiss'
import { Loader2, Pause, Play, Search } from 'lucide-react'
import { SearchSelect } from '@/components/ui-custom/search-select'
import { SelectField } from '@/components/ui-custom/select-field'
import { toast } from '@/lib/notify'
import { useFilterCatalog, useFilterProbe, useFilterSearch, useJudges } from '@/hooks/use-filter-search'
import { COURT_LEVELS, courtsOfLevel, filterKey, FILTER_MAX_PAGES, type FilterSearch } from '@/core/public-orders'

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
  { key: '', label: 'Barchasi' },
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
  const [level, setLevel] = useState('') // «Sud turi» of the site: Oliy sud / shahar va viloyat sudlari / tuman sudlari; it only narrows the courts to choose from
  const [categoryId, setCategoryId] = useState('')
  const [documentTypeId, setDocumentTypeId] = useState('')
  const [judgeId, setJudgeId] = useState('')
  const [movable, setMovable] = useState(false)
  const [open, setOpen] = useState(false)
  const [untilEnd, setUntilEnd] = useState(false) // «Oxirigacha»: do not stop after 60 pages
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
    // the lists differ by court type (economic, civil and administrative have their own courts and categories): what was chosen from them is forgotten
    setLevel('')
    setCourtId('')
    setCategoryId('')
    setDocumentTypeId('')
    setJudgeId('')
  }, [type])
  useEffect(() => setJudgeId(''), [courtId])

  // the courts the chosen «Sud turi» leaves, and which kinds there are (with how many courts each)
  const courts = cat ? courtsOfLevel(cat.courts, level) : []
  const levels = COURT_LEVELS.map((l) => ({ ...l, n: (cat?.courts ?? []).filter((c) => c.level === l.key).length })).filter((l) => l.n > 0)
  // the site's list searches by COURT only (a kind of court sent alone changes nothing: tested), so a kind without a court would silently search everything
  const needsCourt = !!level && !courtId
  const formFilter: FilterSearch = { courtType: type, courtId: courtId || undefined, startDate: from || undefined, endDate: to || undefined, instance: (instance || undefined) as FilterSearch['instance'], categoryId: categoryId || undefined, documentTypeId: documentTypeId || undefined, judgeId: judgeId || undefined, movable: movable || undefined }
  const go = async () => {
    const err = await s.start(formFilter, untilEnd)
    if (err) toast.error(err)
  }
  const st = s.state
  const busy = !!s.running
  const card = useRef<HTMLDetailsElement>(null)
  // a press elsewhere closes the card, unless a search is going (its progress must stay in view)
  useDismiss(open, card, () => setOpen(false), { keep: busy, ignoreDialogs: true })
  // every paused, cut-off or capped search keeps its OWN place on the server (per type, instance, court, dates…; even across a restart)
  const saved = st?.saved ?? []
  const here = saved.find((p) => p.key === filterKey(formFilter))
    const resumable = !busy && !!here
  // a search that was read to the END of the site's list once: from then on only the newest pages are worth reading (the site lists the newest first)
  const doneBefore = !busy && !here ? (st?.completed ?? []).find((p) => p.key === filterKey(formFilter)) : undefined
  const goNew = async () => {
    const err = await s.start(formFilter, false, true)
    if (err) toast.error(err)
  }
  const goOn = async (f?: FilterSearch) => {
    const err = await s.resume(f ?? formFilter, untilEnd)
    if (err) toast.error(err)
  }

  return (
    <details ref={card} className="dw-orders-empty ofs" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>Saytdan filtr boʻyicha olish</summary>
      <div className="ofs-body">
      <OfsLead
        more={
          <>
            <p>
              public.sud.uz dagi filtr bilan bir xil soʻrov: ilova sahifa-sahifa (100 qator, har 10 soniyada bitta sahifa, bir yurishda eng koʻpi {FILTER_MAX_PAGES} sahifa) oʻqib, topilgan qarorlar yozuvini qoʻshadi. «Pauza» darhol toʻxtatadi,
              «Davom ettirish» toʻxtagan sahifadan davom etadi (dastur oʻchsa ham joy saqlanadi).
            </p>
            <p>
              Avval ish turini (iqtisodiy, fuqarolik, maʼmuriy) tanlang: sudlar va kategoriyalar roʻyxati shunga qarab oʻzgaradi. «Sud turi» (oliy, shahar va viloyat, tuman) sudlar roʻyxatini toraytiradi; qidirish esa tanlangan sud boʻyicha ketadi.
            </p>
          </>
        }
      >
        Saytning oʻz filtri bilan bir xil qidiruv: topilgan qarorlar yozuvi qoʻshiladi, fayllar yuklanmaydi (ularni «Barchasini yuklash» bilan olasiz).
      </OfsLead>
      <div className="ofs-grid">
        <label className="ofs-field ofs-short">
          <span className="ofs-l">Ish turi</span>
          <SelectField value={type} onChange={(v) => setType(v as FilterSearch['courtType'])} ariaLabel="Ish turi">
            {TYPES.map((t) => (
              <option key={t.key} value={t.key}>{t.label}</option>
            ))}
          </SelectField>
        </label>
        <label className="ofs-field ofs-short">
          <span className="ofs-l">Instansiya</span>
          <SelectField value={instance} onChange={setInstance} ariaLabel="Instansiya">
            {INSTANCES.map((i) => (
              <option key={i.key} value={i.key}>{i.label}</option>
            ))}
          </SelectField>
        </label>
        {levels.length > 0 && (
          <label className="ofs-field">
            <span className="ofs-l">Sud turi</span>
            <SelectField
              value={level}
              onChange={(v) => {
                setLevel(v)
                if (courtId && v && cat?.courts.find((c) => c.id === courtId)?.level !== v) setCourtId('') // the chosen court is not of that kind
              }}
              ariaLabel="Sud turi"
            >
              <option value="">Barcha sud turlari</option>
              {levels.map((l) => (
                <option key={l.key} value={l.key}>{l.label} · {l.n}</option>
              ))}
            </SelectField>
          </label>
        )}
        <div className="ofs-field">
          <span className="ofs-l">Sud</span>
          {cat && cat.courts.length > 0 ? (
            <SearchSelect value={courtId} onChange={setCourtId} options={courts.map((c) => ({ value: c.id, label: c.name }))} allLabel={level ? 'Tanlang…' : 'Barcha sudlar'} ariaLabel="Sud" placeholder="Sud nomini yozing…" />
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
        <label className="ofs-field ofs-short">
          <span className="ofs-l">Sanadan</span>
          <span className="f-search"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Boshlanish sanasi" /></span>
        </label>
        <label className="ofs-field ofs-short">
          <span className="ofs-l">Sanagacha</span>
          <span className="f-search"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Tugash sanasi" /></span>
        </label>
        <div className="ofs-field ofs-short">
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
        {!busy && (
          <label className="ofs-check" title={`Odatda bir yurish ${FILTER_MAX_PAGES} sahifada toʻxtaydi (har bir «Davom ettirish» yana ${FILTER_MAX_PAGES}). Belgilansa roʻyxat oxirigacha oʻqiladi: tezlik bir xil (har 10 soniyada bitta sahifa), joy har sahifadan keyin saqlanadi, «Pauza» baribir darhol toʻxtatadi`}>
            <input type="checkbox" checked={untilEnd} onChange={(e) => setUntilEnd(e.target.checked)} /> oxirigacha
          </label>
        )}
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
            {doneBefore && (
              <button className="btn btn-primary" onClick={() => void goNew()} title="Roʻyxatning eng yangi sahifalarini oʻqiydi va ketma-ket ikki sahifada yangi qaror chiqmasa toʻxtaydi: eski sahifalar qayta oʻqilmaydi">
                <Search />
                <span>Yangilarini olish</span>
              </button>
            )}
            <button className={resumable || doneBefore ? 'btn btn-outline' : 'btn btn-primary'} disabled={needsCourt} onClick={() => void go()} title={needsCourt ? 'Sud turini tanlagan boʻlsangiz, sudni ham tanlang' : resumable || doneBefore ? 'Shu qidiruvni birinchi sahifadan oxirigacha qayta boshlaydi' : undefined}>
              <Search />
              <span>{resumable || doneBefore ? 'Hammasini qayta oʻqish' : 'Qidirish va qoʻshish'}</span>
            </button>
          </>
        )}
        {cat && (Object.keys(cat.errors).length > 0 || cat.courts.length === 0) && (
          <button className="btn btn-ghost btn-xs" disabled={probe.busy} onClick={() => (probe.text ? probe.clear() : void probe.run(type))} title="Saytning roʻyxatlari nega oʻqilmaganini koʻrsatadi (taxminan yarim daqiqa)">
            {probe.busy ? <Loader2 className="spin" /> : null}
            <span>{probe.busy ? 'Tekshirilmoqda (~30 soniya)…' : probe.text ? 'Yopish' : 'Nega oʻqilmadi?'}</span>
          </button>
        )}
      </div>
      {doneBefore && <div className="faint ofs-note">Bu qidiruv oxirigacha oʻqilgan ({formatDmy(new Date(doneBefore.savedAt))}): «Yangilarini olish» faqat eng yangi sahifalarni oʻqiydi ({doneBefore.rows} qator allaqachon bor).</div>}
      {needsCourt && <div className="faint ofs-note">«Sud turi» faqat sudlar roʻyxatini toraytiradi: qidirish uchun roʻyxatdan sudni tanlang (sayt qarorlarni sud boʻyicha qaytaradi).</div>}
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
