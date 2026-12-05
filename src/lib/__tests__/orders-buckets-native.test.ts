/**
 * The backup's `orders:<yy>` and `pdf:<id>` buckets rendered by the Rust index must be BYTE FOR BYTE what the plain TypeScript renders: a bucket whose bytes are the same is not
 * uploaded again, so one different byte means re-sending the archive. Odd text on purpose: quotes, backslashes, newlines, control characters, emoji, capitals in file ids,
 * fractional file times, orders that share a file, a case with a check and no order, tombstones.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buckets-native-'))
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
  delete process.env.SUD_NATIVE
})
afterAll(() => {
  restore('PUBLIC_ORDERS_DIR', prev.d)
  restore('PUBLIC_ORDERS_BACKUP_DIR', prev.b)
  restore('SUD_DB', prev.db)
  restore('SUD_NATIVE', prev.n)
  void import('@/lib/native/orders-index').then((m) => m.resetOrdersIndexForTests())
  fs.rmSync(dir, { recursive: true, force: true })
})

const hex = (i: number, n = 12) => i.toString(16).padStart(n, '0')
const uuid = (i: number) => `${hex(i, 8)}-0000-4000-8000-${hex(i)}`
const WEIRD = ['Sud "birinchi"', 'Back\\slash', 'line\nbreak', 'tab\there', 'ctrl\u0001x\u001f', 'emoji 😀 test', 'Тошкент шаҳар', 'quote\'s', 'ʻokina', ' sep ', '', 'DEL\u007f']

function make(i: number) {
  const year = [24, 25, 26, 26, 26][i % 5]
  return {
    id: i % 7 === 0 ? `Z-${i}` : `o${i}`,
    caseNumber: i % 53 === 0 ? `weird-${i}` : `4-1001-${year}${String(1 + (i % 12)).padStart(2, '0')}/${i % 90}`,
    instance: ['FIRST', 'APPEAL', 'CASSATION'][i % 3],
    result: WEIRD[i % WEIRD.length],
    court: WEIRD[(i + 3) % WEIRD.length],
    judge: WEIRD[(i + 5) % WEIRD.length],
    category: WEIRD[(i + 7) % WEIRD.length],
    pdfId: i % 11 === 0 ? '' : i % 5 === 0 ? uuid(i % 40).toUpperCase() : uuid(i % 60),
    pdfName: WEIRD[(i + 1) % WEIRD.length] + '.pdf',
    pdfSize: i % 13 === 0 ? i + 0.25 : 1000 + i,
    courtType: (['ECONOMIC', 'CIVIL', 'ADMINISTRATIVE'] as const)[i % 3],
  }
}

describe('orders buckets: Rust index and plain TypeScript are the same bytes', () => {
  test('every bucket: names in the same order, same row counts, same bytes', async () => {
    const store = await import('../public-orders/store')
    const pdf = await import('../public-orders/pdf-store')
    const purged = await import('../public-orders/purged-store')
    await store.appendOrders(Array.from({ length: 700 }, (_, i) => make(i)))
    for (let i = 0; i < 40; i++) await pdf.writePdf(uuid(i), new TextEncoder().encode(`%PDF-1.4 ${i}`), { via: 'download' })
    // fractional file times, in a different order than the names
    for (let i = 0; i < 40; i++) {
      const t = new Date(1_700_000_000_000 + i * 1000 + (i % 3) * 0.6)
      fs.utimesSync(path.join(dir, 'files', `${uuid(i)}.pdf`), t, t)
    }
    pdf.resetPdfList()
    for (let i = 0; i < 12; i++) await store.markChecked({ caseNumber: i < 6 ? `4-1001-26${String(i + 1).padStart(2, '0')}/${900 + i}` : make(i).caseNumber, at: new Date(1_700_000_000_000 + i * 7919).toISOString(), sig: 's', seen: i === 11 ? ['x'] : [], misses: 0, error: i === 10 ? 'boom' : undefined })
    await purged.purgeOrders([{ pdfId: uuid(3), caseNumber: make(3).caseNumber }, { pdfId: uuid(1_000_001), caseNumber: '4-1001-2511/1' }])
    await purged.restorePurged([uuid(1_000_001)])

    const { orderBuckets, orderBucketsPlain } = await import('../orders-buckets')
    const native = await orderBuckets()
    // the bytes are taken at once, as a backup does; what follows resets the index to build the plain way's answer
    const nativeBytes = new Map<string, Buffer | null>()
    for (const [k, v] of native) nativeBytes.set(k, await v.render())
    store.resetOrdersMemo()
    pdf.resetPdfList()
    process.env.SUD_NATIVE = '0'
    const { resetNativeForTests } = await import('@/lib/native/load')
    const { resetOrdersIndexForTests } = await import('@/lib/native/orders-index')
    resetNativeForTests()
    resetOrdersIndexForTests()
    const plain = await orderBucketsPlain()
    delete process.env.SUD_NATIVE
    resetNativeForTests()
    resetOrdersIndexForTests()

    expect([...native.keys()]).toEqual([...plain.keys()])
    expect([...native.keys()].filter((k) => k.startsWith('orders:')).length).toBeGreaterThan(2)
    expect([...native.keys()].filter((k) => k.startsWith('pdf:')).length).toBeGreaterThan(20)
    for (const [name, b] of native) {
      const p = plain.get(name)!
      expect({ name, rows: b.rows }).toEqual({ name, rows: p.rows })
      const [x, y] = [nativeBytes.get(name), await p.render()]
      expect({ name, same: !!x && !!y && Buffer.compare(x, y) === 0 }).toEqual({ name, same: true })
    }
  })
})

describe('a bucket asked for after the index was reset is not a half-empty one', () => {
  test('it is made the plain way', async () => {
    const { orderBuckets } = await import('../orders-buckets')
    const store = await import('../public-orders/store')
    const b = await orderBuckets()
    const name = [...b.keys()].find((k) => k.startsWith('orders:26'))!
    const want = (await b.get(name)!.render())!
    const again = await orderBuckets()
    store.resetOrdersMemo() // the index is emptied between the list and the render
    const got = (await again.get(name)!.render())!
    expect(Buffer.compare(got, want)).toBe(0)
  })
})
