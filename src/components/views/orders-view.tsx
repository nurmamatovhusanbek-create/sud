'use client'

/**
 * Qarorlar — the page for the published court orders (sidebar, below Statistika). Two parts:
 *
 *  1. «Yangi qaror qidirish»: type a case number, search public.sud.uz for its published orders (both back ends, criminal
 *     included) and save the PDFs on this computer: one by one, or «Hammasini yuklab olish».
 *  2. The archive: the stored orders in a list built like Sud ishlari (search, court type, instance, download state, shared
 *     pager), filtered and paged on the SERVER (`GET /api/public-orders/library`). Every row has an explicit button: «Ochish»
 *     (the PDF is on this computer), «Yuklab olish» (never downloaded) or «Qayta yuklash» (saved once, the file has since
 *     been deleted: «Mavjud emas»; the download log remembers its size and date).
 *
 * When public.sud.uz wants a person to pass its captcha, the row shows the same hand-over as the case drawer.
 * Settings › Qarorlar keeps only the queue / cache control panel.
 */

import { CopyText } from '@/components/ui-custom/copy-text'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Download, FileText, Loader2, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { toast } from '@/lib/notify'
import { EmptyBlock, Seg, SkRows } from '@/components/proto/primitives'
import { HarHowTo, HarPicker, OrderHandover } from '@/components/proto/order-handover'
import { DownloadLog } from '@/components/proto/download-log'
import { OrderFilterSearch } from '@/components/proto/order-filter-search'
import { OrderSchedule } from '@/components/proto/order-schedule'
import { OrderParties } from '@/components/proto/order-parties'
import { partyLine } from '@/core/order-parties'
import { SelectField } from '@/components/ui-custom/select-field'
import { ListPagination, clampPage } from '@/components/ui-custom/list-pagination'
import { useDownloadJob } from '@/hooks/use-download-job'
import { getPublicOrdersLibrary, purgeHiddenOrders, importPublicOrderPdf, importPublicOrdersHar, setOrdersHidden, ManualOrderError, openPublicOrderPdf, type LibraryPage } from '@/lib/api-client'
import { batchRange, BATCH_SIZES, DOWNLOAD_LANES, groupProblems, ORDERS_FILE_GAP_SECONDS_DEFAULT, PUBLIC_INSTANCE_LABEL, PUBLIC_RESULT_LABEL, type LibraryItem, type LibraryStatus } from '@/core/public-orders'

const COURT_SEG: { key: string; label: string }[] = [
  { key: '', label: 'Barchasi' },
  { key: 'ECONOMIC', label: 'Iqtisodiy' },
  { key: 'CIVIL', label: 'Fuqarolik' },
  { key: 'ADMINISTRATIVE', label: 'Maʼmuriy' },
  { key: 'CRIMINAL', label: 'Jinoyat' },
]
const INSTANCE_SEG: { key: string; label: string }[] = [
  { key: '', label: 'Barcha bosqich' },
  { key: 'FIRST', label: 'Birinchi' },
  { key: 'APPEAL', label: 'Apellyatsiya' },
  { key: 'CASSATION', label: 'Kassatsiya' },
  { key: 'INSPECTION', label: 'Taftish' },
]

const p2 = (n: number) => String(n).padStart(2, '0')
const dmy = (t: number): string => {
  const d = new Date(t)
  return `${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${d.getFullYear()}`
}
const size = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`)

/** problem kinds that only mean «the site has no file for this order»: the record is kept as data, nothing to tell the person */
const FILELESS = new Set(['missing', 'removed'])

export function OrdersView() {
  // ---- the archive -------------------------------------------------------------------------------------------------
  const [q, setQ] = useState('')
  const [court, setCourt] = useState('')
  const [instance, setInstance] = useState('')
  const [status, setStatus] = useState<LibraryStatus>('saved')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [batchSize, setBatchSize] = useState<number>(500) // «Yuklash qismi»: how many orders one press downloads
  const [batchPart, setBatchPart] = useState(1)
  const [data, setData] = useState<LibraryPage | null>(null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState<string | null>(null) // the row being opened / downloaded
  const [manual, setManual] = useState<LibraryItem | null>(null)
  const [importing, setImporting] = useState(false)
  const [harNote, setHarNote] = useState('') // «HAR 2/5…» while several files are imported
  const [sel, setSel] = useState<Map<string, LibraryItem>>(new Map()) // orders ticked in «Yuklanmagan» / «Mavjud emas» (by file id)
  const first = useRef(true)

  // «Barchasini yuklash» is a SERVER job: this page starts it and watches it, so leaving the page (another tab, a company card) does not stop it
  const dl = useDownloadJob((s) => {
    setTick((n) => n + 1)
    if (s.ok) toast.success(`${s.ok} ta qaror yuklab olindi${s.phase === 'stopped' ? ' (toʻxtatildi)' : ''}`)
    const real = s.problems.filter((p) => !FILELESS.has(p.kind)) // an order the site has no file for is only data: not a problem to announce
    if (real.length || s.deferred || s.note) toast.error(`Yuklash tugadi: ${real.length} ta qarorda muammo bor, pastdagi hisobotga qarang`, { duration: 12000 })
  })
  /** «Tozalangan» › «Butunlay oʻchirish»: every cleared order goes entirely (record and PDF file) */
  const purgeCleared = async () => {
    const n = data?.counts.hidden ?? 0
    if (!n) return
    if (!window.confirm(`Tozalangan ${n} ta qaror butunlay oʻchiriladi: yozuvlari maʼlumotlardan chiqariladi va yuklangan PDF fayllari diskdan oʻchiriladi (Telegram zaxirasida ham keyingi zaxiradan boshlab yoʻq boʻladi). Fayllarni qaytarib boʻlmaydi: kerak boʻlsa saytdan qayta yuklanadi. Davom etamizmi?`)) return
    const r = await purgeHiddenOrders()
    if (!r.ok) {
      toast.error(r.error)
      return
    }
    setSel(new Map())
    setTick((t) => t + 1)
    toast.success(`${r.data.purged} ta qaror butunlay oʻchirildi`, { description: `${r.data.files} ta PDF fayl diskdan olib tashlandi.` })
  }
  const bulk = dl.job?.phase === 'running' ? { done: dl.job.done, total: dl.job.total } : null
  // the lists and counts move while the job works: every finished order leaves «Yuklanmagan» now, not at the end
  const jobDone = dl.job?.phase === 'running' ? dl.job.done : -1
  useEffect(() => {
    if (jobDone > 0) setTick((n) => n + 1)
  }, [jobDone])

  // local read; typing is debounced and a newer request cancels the older one
  useEffect(() => {
    const ac = new AbortController()
    const t = setTimeout(() => {
      getPublicOrdersLibrary({ q: q.trim(), status, court, instance, page, size: pageSize }, ac.signal)
        .then((r) => {
          setFailed(!r.ok)
          if (r.ok) setData(r.data)
        })
        .catch(() => { /* aborted */ })
    }, first.current ? 0 : 250)
    first.current = false
    return () => {
      clearTimeout(t)
      ac.abort()
    }
  }, [q, status, court, instance, page, pageSize, tick])

  // a selection belongs to the view it was made in
  useEffect(() => setSel(new Map()), [status, q, court, instance])
  // …and only to orders that are still to do: one that has been downloaded since (it is `saved` in the fresh list) leaves the selection, so «Tanlanganlarni yuklash (N)» counts what is left
  useEffect(() => {
    if (!data || (status !== 'never' && status !== 'gone')) return
    const done = new Set(data.items.filter((i) => i.state === 'saved').map((i) => i.pdfId.toLowerCase()))
    if (!done.size) return
    setSel((m) => {
      if (![...done].some((k) => m.has(k))) return m
      const n = new Map(m)
      for (const k of done) n.delete(k)
      return n
    })
  }, [data, status])
  // when a job that was started from a selection ends, that selection has been worked through (the orders that failed are in the report under the toolbar, not left ticked)
  const bulkIds = useRef<string[]>([])
  const wasRunning = useRef(false)
  const running = dl.job?.phase === 'running'
  useEffect(() => {
    if (wasRunning.current && !running && bulkIds.current.length) {
      const gone = new Set(bulkIds.current.map((x) => x.toLowerCase()))
      bulkIds.current = []
      setSel((m) => (m.size ? new Map([...m].filter(([k]) => !gone.has(k))) : m))
      setTick((n) => n + 1)
    }
    wasRunning.current = running
  }, [running])

  // a page that no longer exists (the list got shorter) falls back to the last one
  const total = data?.total ?? 0
  const safePage = clampPage(page, total, pageSize)
  useEffect(() => {
    if (data && safePage !== page) setPage(safePage)
  }, [data, safePage, page])

  // ---- opening / downloading ---------------------------------------------------------------------------------------
  const open = async (o: LibraryItem, retryAuto = false) => {
    if (!o.pdfId) {
      toast.error('Bu yozuvda fayl yoʻq')
      return
    }
    setBusy(o.id)
    try {
      const r = await openPublicOrderPdf(o.pdfId, o.pdfName, { retryAuto })
      setManual(null)
      if (!r.saved) toast.error(`PDF ochildi, lekin kompyuterga saqlanmadi${r.saveError ? `: ${r.saveError}` : ''}. Shuning uchun u “Yuklangan” boʻlmaydi`, { duration: 15000 })
      else if (o.state === 'gone') toast.success('Qaror qayta yuklab olindi') // its file had been deleted: the stored order data fetched it again
      setTick((n) => n + 1) // it is on disk now: the badge, the lists and the counts change
    } catch (e) {
      if (e instanceof ManualOrderError) setManual(o)
      else toast.error(e instanceof Error ? e.message : 'Qarorni ochib boʻlmadi')
    } finally {
      setBusy(null)
    }
  }

  const importFile = async (file: File | undefined) => {
    if (!file || !manual) return
    setImporting(true)
    const r = await importPublicOrderPdf(manual.pdfId, file)
    setImporting(false)
    if (!r.ok) {
      toast.error(r.error)
      return
    }
    toast.success('Qaror saqlandi')
    const o = manual
    setManual(null)
    void open(o)
  }

  /**
   * HAR files saved from the browser (one or many): every order PDF in them is stored, matched by the id in its own file request. They go one after another
   * (the server takes one file per request); the answers are added up into ONE message, and a file that fails is named in it without stopping the rest.
   * Overlapping exports are safe on the server: only what is new is written.
   */
  const importHar = async (files: File[]) => {
    if (!files.length) return
    setImporting(true)
    const sum = { saved: 0, matched: 0, skipped: 0, orders: 0, restored: 0 }
    const savedIds = new Set<string>()
    const failed: string[] = []
    for (const [i, file] of files.entries()) {
      if (files.length > 1) setHarNote(`HAR ${i + 1}/${files.length}…`)
      const r = await importPublicOrdersHar(file)
      if (!r.ok) {
        failed.push(files.length > 1 ? `${file.name}: ${r.error}` : r.error)
        continue
      }
      sum.saved += r.data.saved.length
      sum.matched += r.data.matched.length
      sum.skipped += r.data.skipped
      sum.orders += r.data.orders
      sum.restored += r.data.restored
      for (const x of r.data.saved) savedIds.add(x.id)
    }
    setImporting(false)
    setHarNote('')
    const failNote = failed.length ? ` Oʻqib boʻlmadi (${failed.length} ta fayl): ${failed.join(' · ')}` : ''
    if (failed.length === files.length) {
      toast.error(failed.join(' · '), { duration: 12000 })
      return
    }
    const many = files.length > 1 ? `${files.length - failed.length} ta fayldan: ` : ''
    const n = sum.saved
    const lost = n - sum.matched
    if (n === 0) {
      // no new file: logs of search pages only, or overlapping exports where every file was already here
      const parts = [sum.orders ? `${sum.orders} ta yangi yozuv roʻyxatga qoʻshildi` : '', sum.restored ? `${sum.restored} ta qaror «Tozalangan» dan qaytdi` : '', sum.skipped ? `${sum.skipped} ta fayl allaqachon bor` : ''].filter(Boolean)
      toast.success(sum.orders || sum.restored ? 'Qarorlar roʻyxatga qoʻshildi' : 'Yangi qaror yoʻq', { description: `${many}${parts.length ? `${parts.join(', ')}.` : 'Hech narsa oʻzgarmadi.'}${failNote}`, duration: failed.length ? 15000 : 8000 })
      setTick((t) => t + 1)
      return
    }
    toast.success(n === 1 ? 'Qaror saqlandi' : `${n} ta qaror saqlandi`, {
      description: lost
        ? `${lost} tasi roʻyxatda koʻrinmaydi: HAR faylda uning ish raqami yoʻq. Network ochiq turib sahifani yangilang (F5), qarorni qidirib oching va HAR ni qayta saqlang.${failNote}`
        : `${many}${sum.orders} ta yozuv roʻyxatga qoʻshildi${sum.skipped ? `, ${sum.skipped} ta fayl allaqachon bor edi` : ''}${sum.restored ? `, ${sum.restored} ta qaror «Tozalangan» dan qaytdi` : ''}.${failNote}`,
      duration: lost || failed.length ? 20000 : 6000,
    })
    if (manual && savedIds.has(manual.pdfId)) setManual(null)
    setTick((t) => t + 1) // the lists and counts re-read what is on disk now
  }

  // ---- «Tozalash»: clear orders from the lists (their records stay; a search still finds them) -----------------------
  const hide = async (ids: string[]) => {
    if (!ids.length) return
    const r = await setOrdersHidden('hide', ids)
    if (!r.ok) {
      toast.error(r.error)
      return
    }
    setSel(new Map())
    setTick((t) => t + 1)
    toast.success(`${r.data.changed} ta qaror tozalandi`, {
      description: 'Roʻyxatdan va sonlardan chiqdi. Yozuvi (va yuklangan PDF fayli) saqlandi: «Tozalangan» boʻlimidan yoki ish raqami bilan qidirib bir bosishda ochasiz.',
      action: { label: 'Qaytarish', onClick: () => void restore(ids) },
      duration: 12000,
    })
  }
  const restore = async (ids: string[]) => {
    const r = await setOrdersHidden('restore', ids)
    if (!r.ok) {
      toast.error(r.error)
      return
    }
    setTick((t) => t + 1)
    toast.success(`${r.data.changed} ta qaror qaytarildi`)
  }
  /** everything in this view that is NOT ticked, across all pages */
  const clearTheRest = async (state: 'never' | 'gone' | 'saved') => {
    let all: LibraryItem[]
    try {
      all = await collect(state)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Roʻyxatni olib boʻlmadi')
      return
    }
    const rest = all.filter((o) => !sel.has(o.pdfId.toLowerCase()))
    if (!rest.length) {
      toast.info('Tozalanadigan qaror yoʻq')
      return
    }
    if (!window.confirm(`${sel.size} ta tanlangan qaror qoladi, qolgan ${rest.length} tasi roʻyxatdan olib tashlanadi (yozuvlari va PDF fayllari saqlanadi, ish raqami bilan qidirsangiz topiladi). Davom etamizmi?`)) return
    await hide(rest.map((o) => o.pdfId))
  }
  const toggle = (o: LibraryItem) =>
    setSel((m) => {
      const n = new Map(m)
      const k = o.pdfId.toLowerCase()
      if (n.has(k)) n.delete(k)
      else n.set(k, o)
      return n
    })

  const items = data?.items ?? []
  const todo = items.filter((o) => o.state !== 'saved' && o.pdfId)

  /**
   * Hand a list of orders to the server job (it saves them one after another, the gates space the requests). The list and the counts are re-read while it works.
   * Orders that cannot be saved are skipped and reported at the end (see the report under the toolbar), never a reason to stop the rest.
   */
  const runBulk = async (list: LibraryItem[]) => {
    const ids = list.map((o) => o.pdfId)
    const err = await dl.start(ids)
    if (err) toast.error(err)
    else bulkIds.current = ids
  }

  /** Every order in `state` that matches the current filters, across ALL pages (not only the one on screen). */
  const collect = async (state: 'never' | 'gone' | 'saved'): Promise<LibraryItem[]> => {
    const all: LibraryItem[] = []
    for (let pg = 1; pg <= 40; pg++) {
      const r = await getPublicOrdersLibrary({ q: q.trim(), status: state, court, instance, page: pg, size: 100 })
      if (!r.ok) throw new Error(r.error)
      all.push(...r.data.items.filter((i) => i.pdfId))
      if (!r.data.items.length || all.length >= r.data.total) break
    }
    return all
  }

  /** The orders at positions `from`..`from + count - 1` (0-based) of the list in `state`, across pages: only what is needed is read. */
  const collectRange = async (state: 'never' | 'gone', from: number, count: number): Promise<LibraryItem[]> => {
    const out: LibraryItem[] = []
    const PG = 100
    for (let pg = Math.floor(from / PG) + 1; out.length < count; pg++) {
      const r = await getPublicOrdersLibrary({ q: q.trim(), status: state, court, instance, page: pg, size: PG })
      if (!r.ok) throw new Error(r.error)
      const start = (pg - 1) * PG
      r.data.items.forEach((it, i) => {
        const pos = start + i
        if (pos >= from && pos < from + count && it.pdfId) out.push(it)
      })
      if (!r.data.items.length || start + r.data.items.length >= r.data.total) break
    }
    return out
  }

  /** «Yuklash: 501–1000»: one part of the list, like a page of a pagination. */
  const downloadPart = async (state: 'never' | 'gone', total: number) => {
    const b = batchRange(total, batchSize, batchPart)
    let list: LibraryItem[]
    try {
      list = await collectRange(state, b.from - 1, b.count)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Roʻyxatni olib boʻlmadi')
      return
    }
    if (!list.length) {
      toast.info('Yuklanadigan qaror yoʻq')
      return
    }
    if (list.length > 20 && !window.confirm(`${b.from}–${b.to}-oraliqdagi ${list.length} ta qaror birin-ketin yuklanadi (taxminan ${Math.ceil((list.length * (ORDERS_FILE_GAP_SECONDS_DEFAULT + 4)) / 60 / dl.lanes)} daqiqa). Qolganlariga tegilmaydi: keyin yana bir qismni tanlaysiz. Davom etamizmi?`)) return
    await runBulk(list)
  }

  /** «Barchasini yuklash» in the Yuklanmagan / Mavjud emas view. */
  const downloadView = async (state: 'never' | 'gone') => {
    let list: LibraryItem[]
    try {
      list = await collect(state)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Roʻyxatni olib boʻlmadi')
      return
    }
    if (!list.length) {
      toast.info('Yuklanadigan qaror yoʻq')
      return
    }
    // each one costs a captcha and a few seconds: a long list is a decision, not a click
    if (list.length > 20 && !window.confirm(`${list.length} ta qaror birin-ketin yuklanadi (har biri bir necha soniya, jami taxminan ${Math.ceil((list.length * (ORDERS_FILE_GAP_SECONDS_DEFAULT + 4)) / 60 / dl.lanes)} daqiqa${dl.lanes > 1 ? ` (${dl.lanes} ta yoʻl bir vaqtda; yoʻllar kam boʻlsa sekinroq)` : ''}: sayt bloklamasligi uchun bittasi tugagach ${ORDERS_FILE_GAP_SECONDS_DEFAULT} soniya dam olinib keyingisi boshlanadi). Davom etamizmi?`)) return
    await runBulk(list)
  }

  const downloadAll = () => runBulk(todo) // the search result banner: what is on screen

  const counts = data?.counts
  const statusOptions = useMemo(
    () => [
      { key: 'saved', label: `Yuklangan${counts ? ` · ${counts.saved}` : ''}` },
      { key: 'never', label: `Yuklanmagan${counts ? ` · ${counts.never}` : ''}` },
      // saved once, the file has been deleted since: shown only when there is such an order (it is the exception)
      ...(counts && counts.gone > 0 ? [{ key: 'gone', label: `Mavjud emas · ${counts.gone}` }] : status === 'gone' ? [{ key: 'gone', label: 'Mavjud emas' }] : []),
      { key: 'all', label: `Hammasi${counts ? ` · ${counts.all}` : ''}` },
      // cleared by the person: shown only when there are some (their records are kept)
      ...(counts && counts.hidden > 0 ? [{ key: 'hidden', label: `Tozalangan · ${counts.hidden}` }] : status === 'hidden' ? [{ key: 'hidden', label: 'Tozalangan' }] : []),
    ],
    [counts, status],
  )
  // any filter change goes back to page 1
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v)
    setPage(1)
  }
  const filtered = !!(q.trim() || court || instance)

  return (
    <div>
      <div className="hero" style={{ marginBottom: 12 }}>
        <div className="eyebrow">public.sud.uz · mahalliy arxiv</div>
        <h1>
          Qarorlar <span className="g2">arxivi</span>
        </h1>
        <p>
          Eʼlon qilingan sud qarorlari: arxivdan qidiring va qaysilari kompyuteringizga yuklab olinganini koʻring.
          {data ? ` Yuklangan PDF: ${data.savedPdfs} ta · roʻyxatdagi qarorlar: ${data.stored} ta.` : ''}
        </p>
      </div>
      <OrderFilterSearch
        onChanged={(added) => {
          if (added > 0) {
            setStatus('never') // the new records are not downloaded: show them
            setPage(1)
          }
          setTick((t) => t + 1)
        }}
      />

      <OrderSchedule />

      <OrderParties onChanged={() => setTick((t) => t + 1)} />

      <div className="p-card rise-c">
        <div className="filterbar">
          <div className="f-search" style={{ flex: '1 1 380px', minWidth: 260 }}>
            <Search />
            <input
              value={q}
              onChange={(e) => reset(setQ)(e.target.value)}
              placeholder="Arxivdan qidirish: ish raqami (2615) yoki sud, sudya, toifa…"
              aria-label="Arxivdan qidirish"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <Seg options={COURT_SEG} value={court} onChange={reset(setCourt)} />
          <div style={{ flex: 1 }} />
          <button className="btn btn-outline btn-sm" onClick={() => setTick((n) => n + 1)} title="Roʻyxatni qayta oʻqish">
            <RefreshCw />
            <span>Yangilash</span>
          </button>
        </div>
        {/* second row: stage and download state, so the refresh button never ends up alone on a line of its own */}
        <div className="filterbar">
          <Seg options={INSTANCE_SEG} value={instance} onChange={reset(setInstance)} />
          <Seg options={statusOptions} value={status} onChange={(k) => reset(setStatus)(k as LibraryStatus)} />
        </div>

        {failed && !data ? (
          <EmptyBlock icon={<Search />} title="Qidiruvni bajarib boʻlmadi" hint="Server javob bermadi. “Yangilash” ni bosib qayta urinib koʻring." />
        ) : !data ? (
          <SkRows n={6} />
        ) : items.length === 0 ? (
          <EmptyBlock
            icon={<FileText />}
            title={filtered ? 'Filtr boʻyicha qaror topilmadi' : status === 'saved' ? 'Hali birorta qaror PDF si yuklanmagan' : 'Hali saqlangan qaror yoʻq'}
            hint={
              filtered
                ? status === 'saved' && counts && counts.never + counts.gone > 0
                  ? `Yuklanmagan yoki fayli oʻchirilgan ${counts.never + counts.gone} ta mos qaror bor — “Hammasi” ni tanlang.`
                  : 'Boshqa soʻz yoki filtr bilan urinib koʻring. Yangi ish boʻlsa, yuqoridagi “Qidirish” bilan public.sud.uz dan oling.'
                : 'Yuqorida ish raqamini qidirib, qarorlarni yuklab oling.'
            }
          />
        ) : (
          <>
            {status === 'hidden' && (
              <div className="dw-orders-empty" style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap', margin: '0 0 10px' }}>
                <span>Tozalangan qarorlar: <b>{data?.counts.hidden ?? 0} ta</b>. Yozuvlari saqlangan; kerak boʻlsa yuklab oling yoki roʻyxatga qaytaring, keraksizini «Butunlay oʻchirish» bilan yozuvi va faylidan tozalang.</span>
                <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn btn-outline btn-sm" onClick={() => void restore(items.map((o) => o.pdfId))} title="Shu sahifadagilarni roʻyxatga qaytarish">
                    <RefreshCw />
                    <span>Sahifadagilarni qaytarish</span>
                  </button>
                  <button className="btn btn-outline btn-sm" disabled={!!bulk} onClick={() => void purgeCleared()} title="Barcha tozalangan qarorlarni yozuvi va PDF fayli bilan butunlay oʻchirish (barcha sahifalardan)">
                    <Trash2 />
                    <span>Butunlay oʻchirish</span>
                  </button>
                </span>
              </div>
            )}
            {status === 'saved' && sel.size > 0 && (
              <div className="dw-orders-empty" style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap', margin: '0 0 10px' }}>
                <span>Tanlangan: <b>{sel.size} ta</b>. Roʻyxatdan olib tashlansa, yozuvi va PDF fayli saqlanadi; «Tozalangan» boʻlimidan bir bosishda ochiladi.</span>
                <span style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-outline btn-sm" onClick={() => void hide([...sel.values()].map((o) => o.pdfId))} title="Tanlanganlarni roʻyxatdan olib tashlash (yozuvi va PDF fayli saqlanadi)">
                    <Trash2 />
                    <span>Tanlanganlarni oʻchirish</span>
                  </button>
                  <button className="btn btn-outline btn-sm" onClick={() => void clearTheRest('saved')} title="Tanlanmaganlarning hammasini (barcha sahifalardan) roʻyxatdan olib tashlash">
                    <Trash2 />
                    <span>Qolganlarini oʻchirish</span>
                  </button>
                </span>
              </div>
            )}
            {/* a bulk download that is running is visible on EVERY tab of this page (it was shown only in «Yuklanmagan»): where it is, what it is doing or why it waits, and a warning when nothing has moved for minutes */}
            {bulk && dl.job && (
              <div className="dw-orders-empty" style={{ margin: '0 0 10px', display: 'grid', gap: 6, textAlign: 'left' }} role="status">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <b>
                    Yuklanmoqda: {bulk.done}/{bulk.total} · {dl.job.ok} ta yuklandi
                  </b>
                  <button className="btn btn-outline btn-sm" onClick={() => void dl.stop()} title="Hozirgi qarordan keyin toʻxtaydi">
                    <X />
                    <span>Toʻxtatish</span>
                  </button>
                </div>
                {dl.job.note ? <div style={{ color: 'var(--warn-text, var(--neg-text))' }}>{dl.job.note}</div> : dl.job.current ? <div className="faint">Hozir: <span className="mono">{dl.job.current}</span></div> : null}
                {!dl.job.resumeAt && dl.job.activeAt > 0 && Date.now() - dl.job.activeAt > 5 * 60_000 ? (
                  <div style={{ color: 'var(--neg-text)' }}>
                    {Math.round((Date.now() - dl.job.activeAt) / 60_000)} daqiqadan beri harakat yoʻq: yuklash qotib qolgan boʻlishi mumkin. «Toʻxtatish» ni bosib, «Barchasini yuklash» ni qayta bosing (yuklanganlari saqlangan).
                  </div>
                ) : null}
                <DownloadLog lines={dl.job.log} />
              </div>
            )}
            {dl.job && (dl.job.phase === 'done' || dl.job.phase === 'stopped') && (dl.job.problems.some((p) => !FILELESS.has(p.kind)) || dl.job.deferred > 0 || !!dl.job.note) && (
              <div className="dw-orders-empty" style={{ margin: '0 0 10px', display: 'grid', gap: 6, textAlign: 'left' }} role="status">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
                  <b>
                    Yuklash {dl.job.phase === 'stopped' ? 'toʻxtatildi' : 'tugadi'}: {dl.job.ok} ta yuklandi
                    {dl.job.problems.filter((p) => !FILELESS.has(p.kind)).length > 0 ? `, ${dl.job.problems.filter((p) => !FILELESS.has(p.kind)).length} tasida muammo` : ''}
                  </b>
                  <button className="btn btn-outline btn-sm" onClick={() => void dl.clear()}>
                    <X />
                    <span>Yopish</span>
                  </button>
                </div>
                {dl.job.note && <div style={{ color: 'var(--neg-text)' }}>{dl.job.note}</div>}
                <DownloadLog lines={dl.job.log} open />
                {dl.job.deferred > 0 && <div>{dl.job.deferred} ta qaror urinib koʻrilmadi{dl.job.note ? '' : ': sayt ketma-ket 3 ta qarorni rad etdi, hozir avtomatik yuklashni bermayapti. Birozdan keyin (taxminan 30 daqiqa) «Barchasini yuklash» ni qayta bosing: yuklanmaganlari davom ettiriladi.'}</div>}
                {groupProblems(dl.job.problems.filter((p) => !FILELESS.has(p.kind))).map((g) => {
                  const one = g.items.length === 1
                  const title = one ? g.message : `${g.message} (${g.items.length} ta qaror)`
                  return one ? (
                    <div key={g.items[0].pdfId} style={{ fontSize: 12.5, lineHeight: 1.45 }}>
                      <span className="mono">{g.items[0].caseNumber || g.items[0].pdfId}</span>{g.items[0].instance ? ` · ${g.items[0].instance}` : ''} <span className="faint">—</span> {g.message}
                    </div>
                  ) : (
                    <details key={`${g.kind}-${g.items[0].pdfId}`} style={{ fontSize: 12.5, lineHeight: 1.45 }}>
                      <summary style={{ cursor: 'pointer' }}>{title}</summary>
                      <div className="mono" style={{ maxHeight: 140, overflowY: 'auto', margin: '6px 0 0', display: 'flex', flexWrap: 'wrap', gap: '2px 14px' }}>
                        {g.items.map((p) => (
                          <span key={p.pdfId}>{p.caseNumber || p.pdfId}{p.instance ? ` · ${p.instance}` : ''}</span>
                        ))}
                      </div>
                    </details>
                  )
                })}
              </div>
            )}
            {(status === 'never' || status === 'gone') && counts && (status === 'never' ? counts.never : counts.gone) > 0 && (
              <div className="dw-orders-empty" style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap', margin: '0 0 10px' }}>
                <span>
                  {status === 'never' ? 'Yuklanmagan' : 'Fayli oʻchirilgan'} qarorlar: <b>{status === 'never' ? counts.never : counts.gone} ta</b>
                  {filtered ? ' (filtr boʻyicha)' : ''}
                </span>
                <span style={{ display: 'flex', gap: 8 }}>
                  {sel.size > 0 && !bulk && (
                    <>
                      <button className="btn btn-outline btn-sm" onClick={() => void runBulk([...sel.values()])} title="Faqat tanlangan qarorlarni birin-ketin yuklab olish">
                        <Download />
                        <span>Tanlanganlarni yuklash ({sel.size})</span>
                      </button>
                      <button className="btn btn-outline btn-sm" onClick={() => void hide([...sel.values()].map((o) => o.pdfId))} title="Tanlanganlarni roʻyxatdan tozalash (yozuvlari saqlanadi)">
                        <X />
                        <span>Tanlanganlarni tozalash</span>
                      </button>
                      <button className="btn btn-outline btn-sm" onClick={() => void clearTheRest(status)} title="Tanlanmaganlarning hammasini (barcha sahifalardan) tozalash">
                        <X />
                        <span>Qolganlarini tozalash</span>
                      </button>
                    </>
                  )}
                  <span title="Bir vaqtda nechta qaror yuklanadi. Har biri oʻz yoʻlidan (bu kompyuter yoki Cloudflare worker) ketadi va har yoʻl oʻz navbatida dam oladi: saytga bitta manzildan boradigan tezlik oʻzgarmaydi. 1 = bittadan (hozirgidek)">
                    <SelectField size="sm" value={dl.lanes} ariaLabel="Bir vaqtda yuklash" onChange={(v) => void dl.setLanes(Number(v)).then((err) => err && toast.error(err))}>
                      {Array.from({ length: DOWNLOAD_LANES.max }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>{n === 1 ? 'bittadan' : `${n} ta bir vaqtda`}</option>
                      ))}
                    </SelectField>
                  </span>
                  <button className="btn btn-primary btn-sm" disabled={!!bulk} onClick={() => void downloadView(status)} title="Roʻyxatdagi barcha qarorlarni (hamma sahifalardan) birin-ketin yuklab olish">
                    {bulk ? <Loader2 className="spin" /> : <Download />}
                    <span>{bulk ? `Yuklanmoqda ${bulk.done}/${bulk.total}…` : status === 'never' ? `Barchasini yuklash (${counts.never})` : `Barchasini qayta yuklash (${counts.gone})`}</span>
                  </button>
                </span>
              </div>
            )}
            {(status === 'never' || status === 'gone') && counts && (status === 'never' ? counts.never : counts.gone) > BATCH_SIZES[0] && (() => {
              const total = status === 'never' ? counts.never : counts.gone
              const b = batchRange(total, batchSize, batchPart)
              return (
                <div className="dw-orders-empty orders-batch">
                  <span className="faint">Yuklash qismi (roʻyxatni sahifalardek boʻlib, bittasini yuklaydi):</span>
                  <SelectField size="sm" value={batchSize} ariaLabel="Qism hajmi" onChange={(v) => { setBatchSize(Number(v)); setBatchPart(1) }}>
                    {BATCH_SIZES.map((n) => (
                      <option key={n} value={n}>{n} tadan</option>
                    ))}
                  </SelectField>
                  <button className="btn btn-outline btn-xs" disabled={!!bulk || b.part <= 1} onClick={() => setBatchPart(1)} aria-label="Birinchi qism"><ChevronsLeft /></button>
                  <button className="btn btn-outline btn-xs" disabled={!!bulk || b.part <= 1} onClick={() => setBatchPart(b.part - 1)} aria-label="Oldingi qism"><ChevronLeft /></button>
                  <span className="mono">{b.part} / {b.parts}</span>
                  <button className="btn btn-outline btn-xs" disabled={!!bulk || b.part >= b.parts} onClick={() => setBatchPart(b.part + 1)} aria-label="Keyingi qism"><ChevronRight /></button>
                  <button className="btn btn-outline btn-xs" disabled={!!bulk || b.part >= b.parts} onClick={() => setBatchPart(b.parts)} aria-label="Oxirgi qism"><ChevronsRight /></button>
                  <button className="btn btn-primary btn-sm" disabled={!!bulk} onClick={() => void downloadPart(status, total)} title="Faqat shu oraliqdagi qarorlarni yuklaydi; qolganlariga tegmaydi">
                    {bulk ? <Loader2 className="spin" /> : <Download />}
                    <span>Yuklash: {b.from}–{b.to} ({b.count} ta)</span>
                  </button>
                </div>
              )
            })()}
            <ListPagination top page={safePage} pageSize={pageSize} total={total} hideWhenSinglePage={false} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1) }} />
            <div className="list">
              {items.map((o) => (
                <div className="lrow" key={o.id} data-order={o.caseNumber} style={{ cursor: 'default' }}>
                  <div className={`lead${o.state === 'saved' ? ' ink' : ''}`}>
                    {(status === 'never' || status === 'gone' ? o.state !== 'saved' : status === 'saved') && o.pdfId ? (
                      <input
                        type="checkbox"
                        checked={sel.has(o.pdfId.toLowerCase())}
                        disabled={!!bulk}
                        onChange={() => toggle(o)}
                        aria-label={`${o.caseNumber} ni tanlash`}
                        style={{ width: 16, height: 16, cursor: 'pointer' }}
                      />
                    ) : (
                      <FileText />
                    )}
                  </div>
                  <div className="main-c">
                    <CopyText text={o.caseNumber} />
                    <div className="sub">
                      {[PUBLIC_INSTANCE_LABEL[o.instance] || o.instance, o.court, o.judge].filter(Boolean).join(' · ') || '-'}
                      {o.category ? ` · ${o.category}` : ''}
                    </div>
                    {o.parties?.length ? <div className="sub">{partyLine(o.parties)}</div> : null}
                  </div>
                  {o.result ? <span className="badge b-neu">{PUBLIC_RESULT_LABEL[o.result] || o.result}</span> : null}
                  {o.state === 'saved' && o.hidden ? <span className="badge b-neu" title="Roʻyxatdan olib tashlangan; yozuvi va PDF fayli saqlangan">Tozalangan</span> : null}
                  {o.state === 'saved' ? (
                    <span className="badge b-pos">
                      <CheckCircle2 style={{ width: 12, height: 12, marginRight: 4, verticalAlign: '-2px' }} />
                      Yuklangan
                    </span>
                  ) : o.state === 'gone' ? (
                    <span className="badge b-warn" title={`${dmy(o.savedAt)} da yuklangan, keyin fayl oʻchirilgan. “Qayta yuklash” ni bossangiz qaytadan yuklab olinadi.`}>
                      Mavjud emas
                    </span>
                  ) : o.hidden ? (
                    <span className="badge b-neu" title="Roʻyxatdan tozalangan; yozuvi saqlangan">Tozalangan</span>
                  ) : (
                    <span className="badge b-neu">Yuklanmagan</span>
                  )}
                  <div className="amt">
                    {o.state !== 'never' ? size(o.size) : o.pdfSize ? size(o.pdfSize) : '-'}
                    <small>{o.state === 'saved' ? dmy(o.savedAt) : o.state === 'gone' ? `${dmy(o.savedAt)} · oʻchirilgan` : ''}</small>
                  </div>
                  {o.state === 'saved' && !o.hidden && o.pdfId && (
                    <button className="btn btn-outline btn-sm" disabled={!!bulk} onClick={() => void hide([o.pdfId])} title="Roʻyxatdan olib tashlash (yozuvi va PDF fayli saqlanadi; «Tozalangan» boʻlimidan ochiladi)" aria-label={`${o.caseNumber} ni roʻyxatdan oʻchirish`}>
                      <Trash2 />
                      <span>Oʻchirish</span>
                    </button>
                  )}
                  {o.hidden && (
                    <button className="btn btn-outline btn-sm" disabled={!!bulk} onClick={() => void restore([o.pdfId])} title="Roʻyxatga qaytarish">
                      <RefreshCw />
                      <span>Qaytarish</span>
                    </button>
                  )}
                  <button
                    className={`btn btn-sm ${o.state === 'saved' ? 'btn-primary' : 'btn-outline'}`}
                    disabled={!o.pdfId || busy === o.id || !!bulk}
                    onClick={() => void open(o)}
                    title={o.state === 'saved' ? 'Saqlangan PDF ni ochish' : o.state === 'gone' ? 'Fayl oʻchirilgan: public.sud.uz dan qayta yuklab ochish' : 'public.sud.uz dan yuklab olib ochish'}
                  >
                    {busy === o.id ? <Loader2 className="spin" /> : o.state === 'saved' ? <FileText /> : <Download />}
                    <span>{o.state === 'saved' ? 'Ochish' : o.state === 'gone' ? 'Qayta yuklash' : 'Yuklab olish'}</span>
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {/* the site shows some orders only in a pop-up (no download button): a HAR saved from the browser carries the file */}
        <div className="dw-orders-empty" style={{ marginTop: 12, display: 'grid', gap: 6 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <HarPicker importing={importing} note={harNote} onHar={(f) => void importHar(f)} />
            <span className="faint" style={{ fontSize: 12.5 }}>Brauzerdan saqlangan HAR fayl: qarorni oʻzi topadi.</span>
          </span>
          <HarHowTo />
        </div>

        {manual && (
          <div style={{ marginTop: 12 }}>
            <p className="faint" style={{ fontSize: 12.5, margin: '0 0 6px' }}>
              Qaror: <b className="mono">{manual.caseNumber}</b>
            </p>
            <OrderHandover importing={importing} busy={busy === manual.id} onFile={(f) => void importFile(f)} onHar={(f) => void importHar(f)} onRetry={() => void open(manual, true)} />
          </div>
        )}
      </div>
    </div>
  )
}
