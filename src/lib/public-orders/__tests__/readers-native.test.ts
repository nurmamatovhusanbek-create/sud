/** The readers that want the whole archive (party cases, purge, restore, HAR, filter crawl, data map) answer the same through the Rust index and the plain TypeScript. */
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readers-native-'))
let prev: Record<string, string | undefined> = {}
const restore = (k: string, v: string | undefined) => {
  if (v === undefined) delete process.env[k]
  else process.env[k] = v
}
beforeAll(() => {
  prev = { d: process.env.PUBLIC_ORDERS_DIR, b: process.env.PUBLIC_ORDERS_BACKUP_DIR, db: process.env.SUD_DB, n: process.env.SUD_NATIVE }
  process.env.PUBLIC_ORDERS_DIR = dir
  process.env.PUBLIC_ORDERS_BACKUP_DIR = path.join(dir, 'bak')
  process.env.SUD_DB = path.join(dir, 'sud.db')
})
afterAll(() => {
  restore('PUBLIC_ORDERS_DIR', prev.d)
  restore('PUBLIC_ORDERS_BACKUP_DIR', prev.b)
  restore('SUD_DB', prev.db)
  restore('SUD_NATIVE', prev.n)
  void import('@/lib/native/orders-index').then((m) => m.resetOrdersIndexForTests())
  fs.rmSync(dir, { recursive: true, force: true })
})

const uuid = (i: number) => `${i.toString(16).padStart(8, '0')}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const ord = (i: number) => ({
  id: `o${i}`,
  caseNumber: `4-1001-26${String(1 + (i % 12)).padStart(2, '0')}/${i % 40}`, // several orders per case
  instance: ['FIRST', 'APPEAL'][i % 2],
  result: '',
  court: 'Sud',
  judge: 'J',
  category: 'C',
  pdfId: i % 9 === 0 ? '' : uuid(i % 120),
  pdfName: `${i}.pdf`,
  pdfSize: 10 + i,
  courtType: (['ECONOMIC', 'CIVIL', 'ADMINISTRATIVE', 'CRIMINAL'] as const)[Math.floor(i / 40) % 4], // a case keeps one court type
})

async function both<T>(f: () => Promise<T>): Promise<{ native: T; plain: T }> {
  const m = {
    store: await import('../store'),
    pdf: await import('../pdf-store'),
    load: await import('@/lib/native/load'),
    idx: await import('@/lib/native/orders-index'),
  }
  const reset = () => {
    m.load.resetNativeForTests()
    m.idx.resetOrdersIndexForTests()
    m.store.resetOrdersMemo()
    m.pdf.resetPdfList()
  }
  delete process.env.SUD_NATIVE
  reset()
  const native = await f()
  expect(m.idx.ordersIndex()).not.toBeNull()
  process.env.SUD_NATIVE = '0'
  reset()
  const plain = await f()
  delete process.env.SUD_NATIVE
  reset()
  return { native, plain }
}

describe('whole-archive readers: Rust index and plain TypeScript agree', () => {
  beforeAll(async () => {
    const store = await import('../store')
    const pdf = await import('../pdf-store')
    const purged = await import('../purged-store')
    await store.appendOrders(Array.from({ length: 400 }, (_, i) => ord(i)))
    for (let i = 0; i < 50; i++) await pdf.writePdf(uuid(i * 2), new TextEncoder().encode(`%PDF-1.4 ${i}`), { via: 'download' })
    await pdf.writePdf(uuid(5000), new TextEncoder().encode('%PDF-1.4 no order'), { via: 'import' }) // a file with no order
    await purged.purgeOrders([{ pdfId: uuid(7), caseNumber: ord(7).caseNumber }])
  })

  test('the cases of the party job, downloaded first', async () => {
    const { listCases } = await import('../party-job-real')
    for (const scope of ['downloaded', 'all'] as const) {
      const r = await both(() => listCases(scope))
      expect(r.native).toEqual(r.plain)
    }
    const r = await both(() => listCases('all'))
    expect(r.native.length).toBeGreaterThan(20)
    expect(r.native.some((c) => c.court === 'criminal')).toBe(false) // criminal cases are left out
  })

  test('orders by file id, by order id, the file-id check, the known ids and the file totals', async () => {
    const store = await import('../store')
    const pdf = await import('../pdf-store')
    const ids = new Set([uuid(2), uuid(4), uuid(7), uuid(9999)])
    const a = await both(() => store.ordersOfPdfs(ids))
    expect(a.native).toEqual(a.plain)
    expect(a.native.length).toBeGreaterThan(0)
    const b = await both(async () => [await store.orderById('o5'), await store.orderById('nope'), await store.hasOrderOfPdf(uuid(4)), await store.hasOrderOfPdf(uuid(5000)), await store.hasOrderOfPdf(uuid(7))])
    expect(b.native).toEqual(b.plain)
    expect(b.native[2]).toBe(true)
    expect(b.native[3]).toBe(false) // a file with no order
    expect(b.native[4]).toBe(false) // purged
    const c = await both(async () => {
      const k = await store.knownOrderIds()
      const before = [k.has('o3'), k.has('zzz')]
      k.add('zzz')
      return [...before, k.has('zzz')]
    })
    expect(c.native).toEqual([true, false, true])
    expect(c.plain).toEqual(c.native)
    const d = await both(() => pdf.pdfTotals())
    expect(d.native).toEqual(d.plain)
    expect(d.native.count).toBe(51)
  })

  test('the stored count of the settings page, and the purge of cleared orders', async () => {
    const store = await import('../store')
    const r = await both(async () => (await store.cacheStats()).orders)
    expect(r.native).toBe(r.plain)
    const hidden = await import('../hidden-store')
    await hidden.setHidden('hide', [uuid(2), uuid(4)])
    const { purgeHiddenOrders } = await import('../purge-hidden')
    const out = await purgeHiddenOrders()
    expect(out.purged).toBeGreaterThan(0)
    expect(out.files).toBe(2)
    // what is purged is out of every answer, both ways
    const after = await both(() => store.ordersOfPdfs(new Set([uuid(2), uuid(4)])))
    expect(after.native).toEqual([])
    expect(after.plain).toEqual([])
  })
})
