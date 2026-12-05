/** The filtered search job and the pure parts it stands on (no network). */
import { describe, expect, test } from 'bun:test'
import { courtsOf, courtsOfLevel, dictionaryPaths, mergeDuplicates, optionsOf, filterKey, FILTER_MAX_PAGES, filterListPath, parseListPage, validateFilterSearch, type FilterSearch, type ListPage, type RawPublication, type StoredOrder } from '@/core/public-orders'
import { createFilterSearch, MAX_PLACES, type FilterResume } from '../filter-job'

const COURT = '0bd0e2f9-7f04-4af4-ac10-c6fd9f6d0241'
const row = (n: number): RawPublication => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, case_number: `4-1001-2401/${n}`, instance: 'FIRST', result: 'FULFILLED', pdf: { id: `11111111-0000-4000-8000-${String(n).padStart(12, '0')}`, name: 'x', size: 10 } })
const page = (from: number, n: number, extra: Partial<ListPage> = {}): ListPage => ({ rows: Array.from({ length: n }, (_, i) => row(from + i)), totalElements: null, totalPages: null, last: null, ...extra })
const F: FilterSearch = { courtType: 'ECONOMIC', courtId: COURT, movable: true }

describe('the filter and its URL', () => {
  test('the site’s own request is built from the filters, in the site’s order', () => {
    expect(filterListPath(F, 0)).toBe(`/publications/list?size=100&page=0&court_type=ECONOMIC&court_id=${COURT}&is_movable_property=true`)
    expect(filterListPath({ courtType: 'CIVIL', startDate: '2026-01-01', endDate: '2026-01-31', instance: 'APPEAL' }, 2)).toBe('/publications/list?size=100&page=2&court_type=CIVIL&startDate=2026-01-01&endDate=2026-01-31&instance=APPEAL')
  })
  test('category, document type and judge go into the URL; administrative adds the site\u2019s own withCreated', () => {
    expect(filterListPath({ courtType: 'CIVIL', categoryId: '42', documentTypeId: '7', judgeId: COURT }, 0)).toBe(`/publications/list?size=100&page=0&court_type=CIVIL&category_id=42&document_type_id=7&judge_id=${COURT}`)
    expect(filterListPath({ courtType: 'ADMINISTRATIVE' }, 1)).toBe('/publications/list?size=100&page=1&court_type=ADMINISTRATIVE&withCreated=true')
    expect(validateFilterSearch({ courtType: 'CIVIL', categoryId: 42, documentTypeId: ' 7 ', judgeId: 'a-b_c' })).toEqual({ ok: true, value: { courtType: 'CIVIL', categoryId: '42', documentTypeId: '7', judgeId: 'a-b_c' } })
    expect(validateFilterSearch({ courtType: 'CIVIL', categoryId: '../x' }).ok).toBe(false)
  })
  test('the dictionaries\u2019 paths: the same whatever the instance; the judges of a court only for a sane id', () => {
    expect(dictionaryPaths.courts('ECONOMIC')).toBe('/publications/courts?claim_type=ECONOMIC')
    expect(dictionaryPaths.categories('CIVIL')).toBe('/publications/categories?claim_type=CIVIL')
    expect(dictionaryPaths.documentTypes()).toBe('/publications/document_types')
    expect(dictionaryPaths.judges(COURT)).toBe(`/publications/judges/${COURT}`)
    expect(dictionaryPaths.judges('../x')).toBeNull()
  })
  test('the court dictionary: the kind of court is kept, Cyrillic names are shown in Latin, and the kinds narrow the list', () => {
    const rows = [
      { id: COURT, level: 'REGION', names: { uz: 'Тошкент шаҳар суди (Иқтисодий)', ru: 'Ташкентский городской суд' } },
      { id: '11111111-0000-4000-8000-000000000001', level: 'DISTRICT', names: { uz: 'Navoiy tumanlararo iqtisodiy sudi' } },
      { id: '11111111-0000-4000-8000-000000000002', level: 'SUPREME', names: { uz: 'Ўзбекистон Республикаси Олий суди (Иқтисодий)' } },
      { id: '11111111-0000-4000-8000-000000000003', names: { uz: 'Noma’lum' } },
      { id: '11111111-0000-4000-8000-000000000004', level: 'DISTRICT', names: { uz: "Fuqarolik ishlari bo'yicha Urgut tuman sudi" } },
      { id: '11111111-0000-4000-8000-000000000005', level: 'REGION', names: { uz: 'Qoraqalpog‘iston Respublikasi ma’muriy sudi' } },
    ]
    const courts = courtsOf(rows)
    const by = (id: string) => courts.find((c) => c.id === id)!
    expect(by(COURT)).toEqual({ id: COURT, name: 'Toshkent shahar sudi (Iqtisodiy)', level: 'REGION' })
    expect(by('11111111-0000-4000-8000-000000000002')).toMatchObject({ level: 'SUPREME', name: 'Oʻzbekiston Respublikasi Oliy sudi (Iqtisodiy)' })
    expect(by('11111111-0000-4000-8000-000000000003').level).toBeUndefined()
    expect(courtsOfLevel(courts, 'DISTRICT').map((c) => c.name)).toEqual(['Fuqarolik ishlari boʻyicha Urgut tuman sudi', 'Navoiy tumanlararo iqtisodiy sudi']) // one kind of apostrophe, whatever the site wrote
    expect(by('11111111-0000-4000-8000-000000000005').name).toBe('Qoraqalpogʻiston Respublikasi maʼmuriy sudi')
    expect(courtsOfLevel(courts, '')).toHaveLength(6)
    expect(courtsOfLevel(courts, 'REGION').map((c) => c.id).sort()).toEqual([COURT, '11111111-0000-4000-8000-000000000005'].sort())
  })
  test('categories under one name are ONE option: the +100 copies, case, apostrophes and Cyrillic spellings merge; the original code wins', () => {
    const U = (n: number) => `22222222-0000-4000-8000-${String(n).padStart(12, '0')}`
    const rows = [
      { id: U(1), code: '105', names: { uz: 'Pudrat shartnomasi yuzasidan' } },
      { id: U(2), code: '5', names: { uz: 'Pudrat shartnomasi yuzasidan' } },
      { id: U(3), code: '20', names: { uz: 'Boshqa shartnomalar yuzasidan' } },
      { id: U(4), code: '120', names: { uz: 'Бошқа шартномалар юзасидан' } },
      { id: U(5), code: '22', names: { uz: "Mulk huquqini tan olish to'g'risidagi nizolar" } },
      { id: U(6), code: '122', names: { uz: 'Mulk huquqini tan olish to‘g‘risidagi  nizolar' } },
      { id: U(7), code: '9', names: { uz: 'Kredit shartnomasi yuzasidan' } },
    ]
    const merged = mergeDuplicates(optionsOf(rows))
    expect(merged.map((o) => [o.name, o.id, o.merged ?? 1])).toEqual([
      ['Boshqa shartnomalar yuzasidan', U(3), 2],
      ['Kredit shartnomasi yuzasidan', U(7), 1],
      ['Mulk huquqini tan olish toʻgʻrisidagi nizolar', U(5), 2],
      ['Pudrat shartnomasi yuzasidan', U(2), 2],
    ])
  })
  test('a dictionary with numeric ids is read too (ids kept as text)', () => {
    expect(courtsOf([{ id: 12, name: { uz: 'Ijara' } }, { id: 3, name: 'Qarz' }, { name: 'no id' }])).toEqual([{ id: '12', name: 'Ijara' }, { id: '3', name: 'Qarz' }].sort((a, b) => a.name.localeCompare(b.name, 'uz')))
  })
  test('only values the list accepts are let through', () => {
    expect(validateFilterSearch({ courtType: 'economic', courtId: COURT.toUpperCase(), startDate: '2026-01-01', movable: true })).toEqual({ ok: true, value: { courtType: 'ECONOMIC', courtId: COURT, startDate: '2026-01-01', movable: true } })
    for (const bad of [{}, { courtType: 'CRIMINAL' }, { courtType: 'ECONOMIC', courtId: '../x' }, { courtType: 'ECONOMIC', startDate: '1.1.2026' }, { courtType: 'ECONOMIC', startDate: '2026-02-01', endDate: '2026-01-01' }, { courtType: 'ECONOMIC', instance: 'X' }, null]) {
      expect(validateFilterSearch(bad).ok).toBe(false)
    }
  })
  test('a list answer is read tolerantly; a court dictionary too', () => {
    expect(parseListPage({ content: [row(1)], totalElements: 250, totalPages: 3, last: false })).toMatchObject({ totalElements: 250, totalPages: 3, last: false })
    expect(parseListPage({ message: 'error' })).toBeNull()
    expect(courtsOf([{ id: COURT, name: { uz: 'Toshkent shahar iqtisodiy sudi', ru: 'x' } }, { id: '../nope', name: 'x' }, { id: '11111111-0000-4000-8000-000000000001', name: 'Andijon' }]).map((c) => c.name)).toEqual(['Andijon', 'Toshkent shahar iqtisodiy sudi'])
    expect(courtsOf({ content: [{ id: COURT, names: { uz: 'A' } }] })).toEqual([{ id: COURT, name: 'A' }])
    expect(courtsOf('rubbish')).toEqual([])
  })
})

function rig(pages: Array<ListPage | Error>, known: string[] = [], saved: FilterResume[] = []) {
  const stored: StoredOrder[] = []
  const asked: number[] = []
  const disk: { v: FilterResume[] } = { v: saved }
  const gate: { hold: ((signal: AbortSignal) => Promise<void>) | null; rest: ((signal: AbortSignal) => Promise<void>) | null } = { hold: null, rest: null }
  const slept: number[] = []
  const job = createFilterSearch({
    sleep: async (ms, signal) => {
      slept.push(ms)
      if (gate.rest) await gate.rest(signal)
    },
    page: async (_f, p, signal) => {
      asked.push(p)
      if (gate.hold) await gate.hold(signal)
      const r = pages[p] ?? page(0, 0)
      if (r instanceof Error) throw r
      return r
    },
    known: async () => new Set(known),
    store: async (o) => void stored.push(...o),
    save: async (r) => void (disk.v = r),
    load: async () => disk.v,
  })
  return { job, stored, asked, disk, gate, slept }
}

const place = (f: FilterSearch, next: number, over: Partial<FilterResume> = {}): FilterResume => ({ key: filterKey(f), filter: f, next, rows: next * 100, added: next * 100, total: null, pages: null, startedAt: 1, savedAt: 1, ...over })

/** a request that never answers until it is aborted (like a paced or slow one) */
const hang = (signal: AbortSignal): Promise<void> =>
  new Promise((_res, rej) => signal.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true }))

describe('«only the new pages» after a search was read to the end', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => row(i).id!)
  const done = (over: Partial<FilterResume> = {}): FilterResume => place(F, 0, { complete: true, rows: 230, added: 230, total: 230, ...over })

  test('it stops once two pages in a row bring nothing new, and the old pages are not read again', async () => {
    const r = rig([page(0, 100), page(100, 100), page(200, 30)], ids(230), [done()])
    await r.job.ready()
    expect(r.job.start(F, { newOnly: true })).toEqual({ ok: true })
    await r.job.settled()
    expect(r.asked).toEqual([0, 1]) // not page 2 and beyond
    expect(r.job.state()).toMatchObject({ phase: 'done', added: 0, resumeFrom: null })
    expect(r.job.state().note).toContain('qayta oʻqilmadi')
    expect(r.job.state().completed).toHaveLength(1)
  })
  test('new records at the front are stored, and the run goes on past them until the quiet pages', async () => {
    const newest = Array.from({ length: 40 }, (_, i) => row(1000 + i))
    const p0: ListPage = { rows: [...newest, ...Array.from({ length: 60 }, (_, i) => row(i))], totalElements: null, totalPages: null, last: null }
    const r = rig([p0, page(60, 100), page(160, 70), page(0, 100)], ids(230), [done()])
    await r.job.ready()
    r.job.start(F, { newOnly: true })
    await r.job.settled()
    expect(r.asked).toEqual([0, 1, 2]) // page 0 had new ones, pages 1 and 2 had none
    expect(r.job.state()).toMatchObject({ added: 40, phase: 'done' })
    expect(r.stored).toHaveLength(40)
  })
  test('a page full of new records keeps it reading (the quiet count restarts)', async () => {
    const r = rig([page(1000, 100), page(1100, 100), page(0, 100), page(100, 100), page(200, 30)], ids(230), [done()])
    await r.job.ready()
    r.job.start(F, { newOnly: true })
    await r.job.settled()
    expect(r.asked).toEqual([0, 1, 2, 3])
    expect(r.job.state().added).toBe(200)
  })
  test('it needs a search that was read to the end once', async () => {
    const r = rig([page(0, 100)], [], [])
    await r.job.ready()
    expect(r.job.start(F, { newOnly: true })).toEqual({ ok: false, error: expect.stringContaining('oxirigacha') })
    // a search that was only paused is not «read to the end» either
    const p = rig([page(0, 100)], [], [place(F, 3)])
    await p.job.ready()
    expect(p.job.start(F, { newOnly: true }).ok).toBe(false)
  })
  test('a failure or a pause during it leaves the «read to the end» record as it was', async () => {
    const r = rig([new Error('boom')], ids(230), [done()])
    await r.job.ready()
    r.job.start(F, { newOnly: true })
    await r.job.settled()
    expect(r.job.state().phase).toBe('error')
    expect(r.job.state().saved).toEqual([]) // no place to «continue»: running «Yangilarini olish» again is enough
    expect(r.job.state().completed).toHaveLength(1)
    expect(r.disk.v[0]).toMatchObject({ complete: true })
  })
  test('«Davom ettirish» is never offered for a search that was read to the end; a full run again replaces the record', async () => {
    const r = rig([page(0, 100), page(100, 30)], ids(230), [done()])
    await r.job.ready()
    expect(r.job.resume(F).ok).toBe(false)
    r.job.start(F)
    await r.job.settled()
    expect(r.asked).toEqual([0, 1]) // the ordinary run reads from the first page to the end
    expect(r.job.state().completed).toHaveLength(1)
  })
})

describe('the job', () => {
  test('pages until a short page, stores the new records once, counts what was new', async () => {
    const r = rig([page(0, 100), page(100, 100), page(200, 30)], [row(0).id!])
    r.job.start(F)
    await r.job.settled()
    expect(r.asked).toEqual([0, 1, 2])
    expect(r.job.state()).toMatchObject({ phase: 'done', page: 3, rows: 230, added: 229, resumeFrom: null })
    expect(r.stored).toHaveLength(229)
    expect(r.stored[0]).toMatchObject({ courtType: 'ECONOMIC', instance: 'FIRST' })
    expect(r.job.state().saved).toEqual([]) // reached the end: nothing to continue…
    expect(r.job.state().completed).toHaveLength(1) // …but it is remembered as read to the end
    expect(r.disk.v).toMatchObject([{ complete: true, rows: 230 }])
  })
  test('the site’s own total decides the last page', async () => {
    const r = rig([page(0, 100, { totalElements: 200, totalPages: 2 }), page(100, 100, { totalElements: 200, totalPages: 2 }), page(200, 100)])
    r.job.start(F)
    await r.job.settled()
    expect(r.asked).toEqual([0, 1])
    expect(r.job.state()).toMatchObject({ total: 200, pages: 2, rows: 200 })
  })
  test('the site’s own «last» flag is not trusted: it says true on page 2 of 11 (verified live), so the search goes on to the page count', async () => {
    const lastTrue = (from: number, extra: Partial<ListPage> = {}): ListPage => page(from, 100, { last: true, totalElements: 261, totalPages: 3, ...extra })
    const r = rig([lastTrue(0), lastTrue(100), page(200, 61, { last: true, totalElements: 261, totalPages: 3 })])
    r.job.start(F)
    await r.job.settled()
    expect(r.asked).toEqual([0, 1, 2])
    expect(r.job.state()).toMatchObject({ phase: 'done', rows: 261, resumeFrom: null, saved: [] })
  })
  test('a short page while the site’s total says more is NOT the end: the place is kept to continue from', async () => {
    const r = rig([page(0, 100, { totalElements: 961, totalPages: null }), page(100, 40, { totalElements: 961, totalPages: null })])
    r.job.start(F)
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ rows: 140, resumeFrom: 2 })
    expect(r.job.state().note).toContain('961')
    expect(r.job.state().saved).toHaveLength(1) // «Davom ettirish» is offered
  })
  test('never more than the page cap per run: it stops, says so, and can be continued', async () => {
    const r = rig(Array.from({ length: FILTER_MAX_PAGES * 2 + 5 }, (_, i) => page(i * 100, 100)))
    r.job.start(F)
    await r.job.settled()
    expect(r.asked).toHaveLength(FILTER_MAX_PAGES)
    expect(r.job.state().note).toContain('Davom ettirish')
    expect(r.job.state().resumeFrom).toBe(FILTER_MAX_PAGES)
    expect(r.job.resume().ok).toBe(true)
    await r.job.settled()
    expect(r.asked).toHaveLength(FILTER_MAX_PAGES * 2) // 60 more, from where it left
    expect(r.asked[FILTER_MAX_PAGES]).toBe(FILTER_MAX_PAGES)
  })
  test('«oxirigacha»: the same pace and saved place, but no stop after 60 pages: it reads to the end of the list', async () => {
    const total = FILTER_MAX_PAGES * 2 + 5
    const r = rig([...Array.from({ length: total - 1 }, (_, i) => page(i * 100, 100)), page((total - 1) * 100, 40)])
    r.job.start(F, { untilEnd: true })
    await r.job.settled()
    expect(r.asked).toHaveLength(total)
    expect(r.job.state()).toMatchObject({ phase: 'done', resumeFrom: null })
    expect(r.job.state().saved).toHaveLength(0) // reached the end: nothing to continue
  })
  test('«oxirigacha» also applies when going on from a saved place', async () => {
    const total = FILTER_MAX_PAGES * 2 + 5
    const r = rig([...Array.from({ length: total - 1 }, (_, i) => page(i * 100, 100)), page((total - 1) * 100, 40)])
    r.job.start(F)
    await r.job.settled() // the usual cap: 60 pages
    expect(r.asked).toHaveLength(FILTER_MAX_PAGES)
    r.job.resume(undefined, { untilEnd: true })
    await r.job.settled()
    expect(r.asked).toHaveLength(total)
    expect(r.job.state().resumeFrom).toBeNull()
  })
  describe('the site fails for a moment (a restarting database answers HTTP 500)', () => {
    const DB500 = 'public.sud.uz list: HTTP 500 \u2014 {"statusCode":500,"message":"terminating connection due to administrator command"}'
    test('the same page is asked again after a rest, and the search goes on as if nothing happened', async () => {
      const pages: Array<ListPage | Error> = [page(0, 100), new Error(DB500), page(200, 100)]
      const r = rig(pages)
      let fails = 2 // page 2 fails twice, then answers
      const orig = pages[1]
      Object.defineProperty(pages, 1, { get: () => (fails-- > 0 ? orig : page(100, 100)) })
      r.job.start(F)
      await r.job.settled()
      expect(r.slept).toEqual([30_000, 60_000])
      expect(r.asked.slice(0, 5)).toEqual([0, 1, 1, 1, 2])
      expect(r.job.state().phase).not.toBe('error')
      expect(r.job.state().note).toBe('')
    })
    test('after the last try it stops as before: the reason is shown and the failed page is the one to continue from', async () => {
      const r = rig([page(0, 100), new Error(DB500)])
      r.job.start(F)
      await r.job.settled()
      expect(r.slept).toEqual([30_000, 60_000, 120_000, 240_000])
      expect(r.asked.filter((p) => p === 1)).toHaveLength(5) // the first try and four more
      expect(r.job.state()).toMatchObject({ phase: 'error', resumeFrom: 1 })
      expect(r.job.state().note).toContain('HTTP 500')
    })
    test('a firewall refusal is never retried (waiting does not lift it, each request lengthens it)', async () => {
      const r = rig([page(0, 100), new Error('public.sud.uz himoya tizimi (WAF) soʻrovni blokladi')])
      r.job.start(F)
      await r.job.settled()
      expect(r.slept).toEqual([])
      expect(r.asked.filter((p) => p === 1)).toHaveLength(1)
      expect(r.job.state().phase).toBe('error')
    })
    test('a pause during the rest ends it at once and keeps the place', async () => {
      const r = rig([page(0, 100), new Error(DB500)])
      r.gate.rest = (signal) => new Promise((res) => signal.addEventListener('abort', () => res()))
      r.job.start(F)
      await new Promise((res) => setTimeout(res, 20)) // it is resting now
      expect(r.job.state().note).toContain('qayta uriniladi (1/4)')
      r.job.stop()
      await r.job.settled()
      expect(r.job.state()).toMatchObject({ phase: 'stopped', resumeFrom: 1 })
      expect(r.asked.filter((p) => p === 1)).toHaveLength(1)
    })
  })
  test('a failure ends it with the reason, what was stored stays, and the failed page is the one to retry', async () => {
    const pages: Array<ListPage | Error> = [page(0, 100), new Error('public.sud.uz firewall blokladi'), page(200, 30)]
    const r = rig(pages)
    r.job.start(F)
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ phase: 'error', note: 'public.sud.uz firewall blokladi', added: 100, resumeFrom: 1 })
    expect(r.stored).toHaveLength(100)
    pages[1] = page(100, 100)
    expect(r.job.resume().ok).toBe(true)
    await r.job.settled()
    expect(r.asked).toEqual([0, 1, 1, 2])
    expect(r.job.state()).toMatchObject({ phase: 'done', rows: 230, added: 230, resumeFrom: null })
  })
  test('one at a time; clear resets', async () => {
    const r = rig([page(0, 100), page(100, 100), page(200, 100)])
    r.gate.hold = hang
    expect(r.job.start(F).ok).toBe(true)
    expect(r.job.start(F).ok).toBe(false)
    expect(r.job.resume().ok).toBe(false)
    r.job.stop()
    await r.job.settled()
    r.job.clear()
    expect(r.job.state().phase).toBe('idle')
    expect(r.job.resume().ok).toBe(false)
  })
})

describe('pause and continue', () => {
  test('pause cancels the request in flight at once, keeps the place, and continuing finishes the job', async () => {
    const r = rig([page(0, 100), page(100, 100), page(200, 30)])
    r.job.start(F)
    await r.job.settled().then(() => undefined, () => undefined)
    // (the first run read everything: start another one that hangs on page 1)
    const r2 = rig([page(0, 100), page(100, 100), page(200, 30)])
    let calls = 0
    r2.gate.hold = (signal) => (++calls === 2 ? hang(signal) : Promise.resolve())
    r2.job.start(F)
    while (calls < 2) await new Promise((res) => setTimeout(res, 1))
    r2.job.stop()
    await r2.job.settled()
    expect(r2.job.state()).toMatchObject({ phase: 'stopped', rows: 100, added: 100, resumeFrom: 1, page: 1 })
    expect(r2.disk.v[0]).toMatchObject({ next: 1, rows: 100, added: 100 })
    r2.gate.hold = null
    expect(r2.job.resume().ok).toBe(true)
    await r2.job.settled()
    expect(r2.asked).toEqual([0, 1, 1, 2])
    expect(r2.job.state()).toMatchObject({ phase: 'done', rows: 230, added: 230, resumeFrom: null, saved: [] })
    expect(r2.disk.v).toMatchObject([{ complete: true }]) // nothing to continue: remembered as read to the end
  })
  test('already stored records are not stored twice when a page is read again', async () => {
    const r = rig([page(0, 100), page(100, 30)], [row(0).id!, row(1).id!])
    r.job.start(F)
    await r.job.settled()
    expect(r.stored).toHaveLength(128)
  })
  test('a search paused before a restart is found again and can be continued', async () => {
    const saved = place(F, 2, { rows: 200, added: 150, total: 230, pages: 3, startedAt: 5 })
    const r = rig([page(0, 100), page(100, 100), page(200, 30)], [], [saved])
    await r.job.ready()
    expect(r.job.state().saved).toHaveLength(1)
    expect(r.job.resume(F).ok).toBe(true)
    await r.job.settled()
    expect(r.asked).toEqual([2])
    expect(r.job.state()).toMatchObject({ phase: 'done', rows: 230, added: 180, resumeFrom: null, saved: [] })
  })
  test('a new search from the start does not touch another search’s place', async () => {
    const other = place({ courtType: 'CIVIL', instance: 'APPEAL' }, 7, { rows: 700 })
    const r = rig([page(0, 30)], [], [other])
    await r.job.ready()
    r.job.start(F)
    await r.job.settled()
    expect(r.asked).toEqual([0])
    expect(r.job.state()).toMatchObject({ phase: 'done', rows: 30, resumeFrom: null })
    expect(r.job.state().saved).toEqual([other]) // the civil appeal search still continues from page 8
  })
})

describe('a place for every search', () => {
  test('the key tells searches apart by type, instance, court, dates…', () => {
    expect(filterKey(F)).not.toBe(filterKey({ ...F, instance: 'APPEAL' }))
    expect(filterKey(F)).not.toBe(filterKey({ ...F, courtType: 'CIVIL' }))
    expect(filterKey(F)).not.toBe(filterKey({ ...F, courtId: '11111111-0000-4000-8000-000000000001' }))
    expect(filterKey(F)).not.toBe(filterKey({ ...F, startDate: '2026-01-01' }))
    expect(filterKey({ courtType: 'CIVIL', courtId: COURT.toUpperCase() })).toBe(filterKey({ courtType: 'CIVIL', courtId: COURT }))
  })
  test('two paused searches each continue from their own page', async () => {
    const A: FilterSearch = { courtType: 'ECONOMIC', instance: 'FIRST' }
    const B: FilterSearch = { courtType: 'CIVIL', instance: 'APPEAL' }
    const pages: Array<ListPage | Error> = [page(0, 100), new Error('blok'), page(200, 30)]
    const r = rig(pages)
    r.job.start(A)
    await r.job.settled() // fails on page 1: A is at page 1
    r.job.start(B)
    await r.job.settled() // B fails on page 1 too
    expect(r.job.state().saved.map((p) => [p.filter.courtType, p.next]).sort()).toEqual([['CIVIL', 1], ['ECONOMIC', 1]])
    pages[1] = page(100, 100)
    r.asked.length = 0
    expect(r.job.resume(A).ok).toBe(true)
    await r.job.settled()
    expect(r.asked).toEqual([1, 2])
    // A is finished and gone; B is still at page 1
    expect(r.job.state().saved.map((p) => p.filter.courtType)).toEqual(['CIVIL'])
    expect(r.job.resume({ courtType: 'ADMINISTRATIVE' }).ok).toBe(false)
  })
  test('a place is forgotten on request, and the oldest go past the limit', async () => {
    const saved = Array.from({ length: MAX_PLACES + 3 }, (_, i) => place({ courtType: 'CIVIL', judgeId: `j${i}` }, 1, { savedAt: 1000 + i }))
    const r = rig([], [], saved)
    await r.job.ready()
    await r.job.forget(saved[10]!.key)
    expect(r.disk.v.length).toBeLessThanOrEqual(MAX_PLACES)
    expect(r.disk.v.some((p) => p.key === saved[10]!.key)).toBe(false)
    expect(r.disk.v.some((p) => p.filter.judgeId === 'j0')).toBe(false) // the oldest one went
  })
})
