/**
 * The Rust index of published orders against the TypeScript it replaces: the SAME random archive goes through `searchLibrary` (core/public-orders) and through the module,
 * and every answer must be identical: the page, its order, the counts, what «stored» says. The TypeScript is the specification; this test is what lets the module stand in for it.
 */
import { beforeAll, describe, expect, mock, test } from 'bun:test'

mock.module('server-only', () => ({}))
const { fold, normalizeCaseNumber, searchLibrary } = await import('@/core/public-orders')
const { ordersIndex, resetOrdersIndexForTests } = await import('../orders-index')
const { resetNativeForTests } = await import('../load')
import type { StoredOrder } from '@/core/public-orders'

// the module state is shared by every test file of the process: start from a clean, switched-on one
let ix: ReturnType<typeof ordersIndex> = null
beforeAll(() => {
  delete process.env.SUD_NATIVE
  resetNativeForTests()
  resetOrdersIndexForTests()
  ix = ordersIndex()
})
const enc = new TextEncoder()

/** a small seeded generator: a failing seed can be run again */
function rng(seed: number) {
  let s = seed >>> 0
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T,>(a: readonly T[]): T => a[Math.floor(next() * a.length)], chance: (p: number) => next() < p }
}

const COURTS = ['Toshkent shahar iqtisodiy sudi', 'Тошкент шаҳар иқтисодий суди', 'Samarqand viloyat iqtisodiy sudi', 'Самарқанд вилояти судининг', 'Andijon tumanlararo sudi', 'Fargʻona viloyati sudi', 'Ўзбекистон Республикаси Олий суди', 'Вiznesni sudi', '']
const JUDGES = ['Aliyev Bahodir Karimovich', 'Рустамова Дилфуза Анваровна', 'Qodirov Sherzod', 'Ёқубов Ёдгор', '', 'O’tkir Hoshimov', 'Gʻaniyev Gʻayrat']
const CATS = ['Shartnomaviy nizolar', 'Банк ва молия низолари', 'Mulkiy huquqlar', 'Sanoat  mulki', '']
const INST = ['FIRST', 'APPEAL', 'CASSATION', 'INSPECTION']
const CT = ['ECONOMIC', 'CIVIL', 'ADMINISTRATIVE']
const NAMES = ['qaror.pdf', 'Қарор_12.pdf', 'hal_qiluv.pdf', 'ҲАЛ_ҚИЛУВ.PDF', '', 'Ajrim 5 .pdf']
const uuid = (i: number) => `${i.toString(16).padStart(8, '0')}-1111-4000-8000-${i.toString(16).padStart(12, '0')}`
const shardOf = (c: string) => [...c].reduce((h, ch) => (Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0), 0x811c9dc5) % 64

function corpus(seed: number, n: number) {
  const r = rng(seed)
  const lines = new Map<number, string[]>() // shard → lines (a re-crawled order appears twice)
  const ids: StoredOrder[] = []
  for (let i = 0; i < n; i++) {
    const caseNumber = `4-${r.pick(['1001', '1401', '1801'])}-26${String(r.int(30)).padStart(2, '0')}/${r.int(900)}`
    const o: StoredOrder = {
      id: `o${i}`,
      caseNumber,
      instance: r.pick(INST),
      result: r.pick(['FULFILLED', 'REFUSED', '']),
      court: r.pick(COURTS),
      judge: r.pick(JUDGES),
      category: r.pick(CATS),
      pdfId: r.chance(0.05) ? '' : r.chance(0.04) ? uuid(r.int(n)) : r.chance(0.05) ? uuid(i).toUpperCase() : uuid(i), // some written in capitals: the key is the lower case, the order keeps what it was given
      pdfName: r.pick(NAMES),
      pdfSize: r.int(1000),
      courtType: r.pick(CT) as StoredOrder['courtType'],
    }
    ids.push(o)
    const sh = shardOf(caseNumber)
    lines.set(sh, [...(lines.get(sh) ?? []), JSON.stringify(o)])
    if (r.chance(0.1)) lines.get(sh)!.push(JSON.stringify({ ...o, result: 'REFUSED', judge: r.pick(JUDGES) })) // re-crawled: the last copy wins
    if (r.chance(0.01)) lines.get(sh)!.push('{"id":"torn","caseNumber":"4-')
  }
  // the app's list: shards in order, rows in file order, the last copy of an id wins and the first position stays
  const byId = new Map<string, StoredOrder>()
  for (const sh of [...lines.keys()].sort((a, b) => a - b)) {
    for (const l of lines.get(sh)!) {
      try {
        const o = JSON.parse(l) as StoredOrder
        if (typeof o.id === 'string' && typeof o.caseNumber === 'string') byId.set(o.id, o)
      } catch { /* torn */ }
    }
  }
  return { lines, list: [...byId.values()], r }
}

function run(seed: number, n: number) {
  const { lines, list, r } = corpus(seed, n)
  ix!.reset()
  for (const [sh, ls] of lines) ix!.ingestShard(sh, enc.encode(ls.join('\n') + '\n'))
  // state: files on disk (ties in time on purpose), the log, cleared, purged
  const saved = new Map<string, { size: number; savedAt: number }>()
  const history = new Map<string, { size: number; savedAt: number }>()
  const hidden = new Set<string>()
  const purged = new Set<string>()
  const pdfIds = [...new Set(list.map((o) => o.pdfId.toLowerCase()).filter(Boolean))]
  for (const id of pdfIds) {
    if (r.chance(0.35)) saved.set(id, { size: r.int(5000), savedAt: r.pick([1000, 2000, 3000, 1700000000000.5, 1700000000001.25, r.int(1e6)]) })
    if (r.chance(0.5)) history.set(id, { size: r.int(5000), savedAt: r.int(1e6) })
    if (r.chance(0.05)) hidden.add(id)
    if (r.chance(0.02)) purged.add(id)
  }
  ix!.filesSet([...saved].map(([id, v]) => ({ id, ...v })))
  ix!.historyIngest(enc.encode([...history].map(([pdfId, v]) => JSON.stringify({ pdfId, ...v, name: 'n', via: 'download' })).join('\n') + '\n'))
  ix!.setHidden(hidden)
  ix!.setPurged(purged)
  const visible = list.filter((o) => !o.pdfId || !purged.has(o.pdfId.toLowerCase()))
  return { list: visible, saved, history, hidden, r }
}

const QUERIES = ['', '2615', '4-1001', '4-1401-2603/1', 'toshkent', 'Тошкент', 'shahar sudi', 'ТОШКЕНТ ШАҲАР', 'g\'afur', 'gʻaniyev', 'o\'tkir', 'qaror', 'ҳал қилув', 'sudi aliyev', 'viznesni', 'ўзбекистон', 'zzzz', '  Toshkent   shahar ', 'olma']

describe('the Rust orders index answers exactly as searchLibrary does', () => {
  test('the module is there (these tests mean nothing without it)', () => {
    expect(ix).not.toBeNull()
  })

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`random archive, seed ${seed}: every query, status, filter and page`, () => {
      const { list, saved, history, hidden, r } = run(seed, 1500)
      const party = new Set(list.filter((_, i) => i % 97 === 0).map((o) => o.caseNumber))
      let checked = 0
      for (const q of QUERIES) {
        for (const status of ['all', 'saved', 'gone', 'never', 'hidden'] as const) {
          for (const courtType of ['', 'ECONOMIC', 'CIVIL'] as const) {
            const instance = r.pick(['', '', 'FIRST', 'APPEAL'])
            const offset = r.pick([0, 0, 25, 50, 400, 1400, 5000])
            const limit = r.pick([1, 25, 25, 100])
            const withParty = r.chance(0.3)
            const want = searchLibrary(list, saved, history, { q, status, courtType, instance, hidden, partyCases: withParty ? party : undefined, offset, limit })
            const got = ix!.search({ qn: normalizeCaseNumber(q), ql: fold(q), searching: !!q.trim(), status, courtType, instance, partyCases: withParty ? [...party] : null, offset, limit })
            const label = `q=${JSON.stringify(q)} status=${status} court=${courtType} inst=${instance} offset=${offset} limit=${limit} party=${withParty}`
            expect({ label, total: got.total, counts: got.counts }).toEqual({ label, total: want.total, counts: want.counts })
            expect({ label, items: got.items }).toEqual({ label, items: JSON.parse(JSON.stringify(want.items)) })
            expect(got.stored).toBe(list.length)
            expect(got.savedPdfs).toBe(saved.size)
            checked++
          }
        }
      }
      expect(checked).toBe(QUERIES.length * 15)
    })
  }

  test('the whole list, the lookup by file id and by case come out as the app\'s own', () => {
    const { list } = run(11, 800)
    expect(ix!.allOrders()).toEqual(JSON.parse(JSON.stringify(list)))
    const byPdf = new Map<string, StoredOrder>()
    for (const o of list) if (o.pdfId) byPdf.set(o.pdfId.toLowerCase(), o)
    for (const [k, o] of [...byPdf].slice(0, 200)) expect(ix!.byPdf(k)).toEqual(JSON.parse(JSON.stringify(o)))
    expect(ix!.byPdf('00000000-0000-4000-8000-000000000000')).toBeUndefined()
    const cases = new Set(list.slice(0, 40).map((o) => o.caseNumber))
    expect(ix!.byCases(cases)).toEqual(JSON.parse(JSON.stringify(list.filter((o) => cases.has(o.caseNumber)))))
    expect(ix!.hasOrder(list[0].id)).toBe(true)
    expect(ix!.hasOrder('nope')).toBe(false)
  })

  test('the haystack folding agrees with the app on many strings (mixed scripts, apostrophes, spaces)', () => {
    const r = rng(99)
    const alphabet = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ ʻʼ’‘`´\'-.,0123456789абвгдежзийклмнопрстуфхцчшъыьэюяўқғҳАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЎҚҒҲЁё\t ']
    const bad: string[] = []
    ix!.reset()
    const lines: string[] = []
    const texts: string[] = []
    for (let i = 0; i < 3000; i++) {
      let t = ''
      for (let k = r.int(14); k >= 0; k--) t += r.pick(alphabet)
      texts.push(t)
      lines.push(JSON.stringify({ id: `h${i}`, caseNumber: `C${i}`, court: t, judge: '', category: '', pdfName: '', pdfId: '', pdfSize: 0, courtType: 'ECONOMIC', instance: 'FIRST', result: '' }))
    }
    ix!.ingestShard(1, enc.encode(lines.join('\n')))
    // for each text: the module and the app's `fold` agree on WHICH haystacks contain its fold
    const folded = texts.map((t) => fold([t, '', '', ''].join(' ')))
    for (let i = 0; i < texts.length; i += 7) {
      const ql = fold(texts[i])
      if (!ql) continue
      const got = ix!.search({ qn: 'ZZZ', ql, searching: true, status: 'all', courtType: '', instance: '', offset: 0, limit: 100000 })
      const want = folded.map((h, j) => (h.includes(ql) ? `C${j}` : '')).filter(Boolean)
      if (got.total !== want.length || JSON.stringify(got.items.map((x) => x.caseNumber).sort()) !== JSON.stringify([...want].sort())) bad.push(JSON.stringify(texts[i]))
    }
    expect(bad).toEqual([])
  })
})
