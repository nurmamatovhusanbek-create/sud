// A download run seen from the Qarorlar page: after each saved PDF the page asks again. Cost of that ask, Rust index vs plain TypeScript, as the archive grows.
// Run: bun test scripts/bench/downloads-native.test.ts   (N=100000 FILES=50000 bun test … for other sizes)
import { afterAll, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const N = Number(process.env.N || 100000)
const FILES = Number(process.env.FILES || 50000)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-dl-'))
process.env.PUBLIC_ORDERS_DIR = dir
process.env.PUBLIC_ORDERS_BACKUP_DIR = path.join(dir, 'bak')
process.env.SUD_DB = path.join(dir, 'sud.db')
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const uuid = (i: number) => `${i.toString(16).padStart(8, '0')}-0000-4000-8000-${(i * 7919).toString(16).padStart(12, '0')}`

test(`page asks after every saved PDF: ${N} orders, ${FILES} files`, async () => {
  const store = await import('../../src/lib/public-orders/store')
  const pdf = await import('../../src/lib/public-orders/pdf-store')
  const lib = await import('../../src/lib/public-orders/library-index')
  const nat = await import('../../src/lib/native/orders-index')
  const load = await import('../../src/lib/native/load')
  const core = await import('../../src/core/public-orders')
  const batch = []
  for (let i = 0; i < N; i++) batch.push({ id: `id-${i}`, caseNumber: `4-1001-26${String(i % 30).padStart(2, '0')}/${i}`, instance: 'FIRST', result: 'R', court: 'Toshkent shahar iqtisodiy sudi', judge: `Judge ${i % 7}`, category: 'Shartnoma', pdfId: uuid(i), pdfName: `qaror_${i}.pdf`, pdfSize: 5000, courtType: 'ECONOMIC' as const })
  for (let i = 0; i < N; i += 20000) await store.appendOrders(batch.slice(i, i + 20000))
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
  for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(dir, 'files', `${uuid(i)}.pdf`), '%PDF-1.4 stub')
  const old = new Date(Date.now() - 10_000)
  fs.utimesSync(path.join(dir, 'files'), old, old)

  for (const mode of ['native', 'plain'] as const) {
    if (mode === 'plain') process.env.SUD_NATIVE = '0'
    else delete process.env.SUD_NATIVE
    load.resetNativeForTests()
    nat.resetOrdersIndexForTests()
    store.resetOrdersMemo()
    pdf.resetPdfList()
    const ask = async () => {
      const q = { q: '', status: 'never' as const, courtType: '' as const, instance: '', offset: 0, limit: 25 }
      if (mode === 'native') return (await lib.libraryNative(q))!
      const [orders, saved] = await Promise.all([store.allOrders(), pdf.listPdfs()])
      const history = await pdf.syncDownloads(saved)
      return core.searchLibrary(orders, saved, history, q)
    }
    let t = performance.now()
    await ask()
    console.log(`[${mode}] first page (cold): ${Math.round(performance.now() - t)} ms`)
    const times: number[] = []
    for (let k = 0; k < 20; k++) {
      await pdf.writePdf(uuid(FILES + k + (mode === 'plain' ? 100 : 0)), new TextEncoder().encode('%PDF-1.4 new'), { via: 'download' })
      t = performance.now()
      await ask()
      times.push(performance.now() - t)
    }
    times.sort((a, b) => a - b)
    console.log(`[${mode}] page after each saved PDF: median ${times[10].toFixed(0)} ms, worst ${times[19].toFixed(0)} ms  (heap ${Math.round(process.memoryUsage().heapUsed / 1048576)} MB, rss ${Math.round(process.memoryUsage().rss / 1048576)} MB)`)
  }
}, 600_000)
