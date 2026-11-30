/** The filtered search job and the pure parts it stands on (no network). */
import { describe, expect, test } from 'bun:test'
import { courtsOf, dictionaryPaths, FILTER_MAX_PAGES, filterListPath, parseListPage, validateFilterSearch, type FilterSearch, type ListPage, type RawPublication, type StoredOrder } from '@/core/public-orders'
import { createFilterSearch } from '../filter-job'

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
  test('the dictionaries\u2019 paths; the judges of a court only for a sane id', () => {
    expect(dictionaryPaths.courts('ECONOMIC')).toBe('/publications/courts?claim_type=ECONOMIC')
    expect(dictionaryPaths.categories('CIVIL')).toBe('/publications/categories?claim_type=CIVIL')
    expect(dictionaryPaths.documentTypes()).toBe('/publications/document_types')
    expect(dictionaryPaths.judges(COURT)).toBe(`/publications/judges/${COURT}`)
    expect(dictionaryPaths.judges('../x')).toBeNull()
    // they differ by instance: the chosen one is passed on (and only a real one)
    expect(dictionaryPaths.courts('ECONOMIC', 'APPEAL')).toBe('/publications/courts?claim_type=ECONOMIC&instance=APPEAL')
    expect(dictionaryPaths.documentTypes('FIRST')).toBe('/publications/document_types?instance=FIRST')
    expect(dictionaryPaths.judges(COURT, 'CASSATION')).toBe(`/publications/judges/${COURT}?instance=CASSATION`)
    expect(dictionaryPaths.categories('CIVIL', 'bogus')).toBe('/publications/categories?claim_type=CIVIL')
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

function rig(pages: Array<ListPage | Error>, known: string[] = []) {
  const stored: StoredOrder[] = []
  const asked: number[] = []
  const job = createFilterSearch({
    page: async (_f, p) => {
      asked.push(p)
      const r = pages[p] ?? page(0, 0)
      if (r instanceof Error) throw r
      return r
    },
    known: async () => new Set(known),
    store: async (o) => void stored.push(...o),
  })
  return { job, stored, asked }
}

describe('the job', () => {
  test('pages until a short page, stores the new records once, counts what was new', async () => {
    const r = rig([page(0, 100), page(100, 100), page(200, 30)], [row(0).id!])
    r.job.start(F)
    await r.job.settled()
    expect(r.asked).toEqual([0, 1, 2])
    expect(r.job.state()).toMatchObject({ phase: 'done', page: 3, rows: 230, added: 229 })
    expect(r.stored).toHaveLength(229)
    expect(r.stored[0]).toMatchObject({ courtType: 'ECONOMIC', instance: 'FIRST' })
  })
  test('the site’s own total decides the last page', async () => {
    const r = rig([page(0, 100, { totalElements: 200, totalPages: 2 }), page(100, 100, { totalElements: 200, totalPages: 2 }), page(200, 100)])
    r.job.start(F)
    await r.job.settled()
    expect(r.asked).toEqual([0, 1])
    expect(r.job.state()).toMatchObject({ total: 200, pages: 2, rows: 200 })
  })
  test('never more than the page cap, and it says so', async () => {
    const r = rig(Array.from({ length: FILTER_MAX_PAGES + 5 }, (_, i) => page(i * 100, 100)))
    r.job.start(F)
    await r.job.settled()
    expect(r.asked).toHaveLength(FILTER_MAX_PAGES)
    expect(r.job.state().note).toContain('toraytiring')
  })
  test('a failure ends it with the reason, and what was stored stays', async () => {
    const r = rig([page(0, 100), new Error('public.sud.uz firewall blokladi')])
    r.job.start(F)
    await r.job.settled()
    expect(r.job.state()).toMatchObject({ phase: 'error', note: 'public.sud.uz firewall blokladi', added: 100 })
    expect(r.stored).toHaveLength(100)
  })
  test('one at a time; stop ends it after the page in flight; clear resets', async () => {
    const r = rig([page(0, 100), page(100, 100), page(200, 100)])
    expect(r.job.start(F).ok).toBe(true)
    expect(r.job.start(F).ok).toBe(false)
    r.job.stop()
    await r.job.settled()
    expect(r.job.state().phase).toBe('stopped')
    r.job.clear()
    expect(r.job.state().phase).toBe('idle')
  })
})
