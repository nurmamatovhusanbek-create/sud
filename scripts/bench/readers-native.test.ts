// The readers that want the whole archive, Rust index vs plain TypeScript: time, and how much the JS heap holds afterwards.
// Run: bun test scripts/bench/readers-native.test.ts   (N=200000 FILES=100000 for the big run)
import { mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const N = Number(process.env.N || 100000)
const FILES = Number(process.env.FILES || 50000)
const MODE = process.env.MODE // 'native' | 'plain' | unset = make the data only
const dir = process.env.DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'bench-rd-'))
process.env.PUBLIC_ORDERS_DIR = dir
process.env.PUBLIC_ORDERS_BACKUP_DIR = path.join(dir, 'bak')
process.env.SUD_DB = path.join(dir, 'sud.db')
if (MODE === 'plain') process.env.SUD_NATIVE = '0'
const uuid = (i: number) => `${i.toString(16).padStart(8, '0')}-0000-4000-8000-${(i * 7919).toString(16).padStart(12, '0')}`
const mb = (x: number) => Math.round(x / 1048576)
const gc = () => (globalThis as { Bun?: { gc: (x: boolean) => void } }).Bun?.gc(true)

// one process per mode, on the same folder:  DIR=/tmp/x N=200000 FILES=100000 bun test scripts/bench/readers-native.test.ts   (makes the data)
//                                            DIR=/tmp/x MODE=native …   and   DIR=/tmp/x MODE=plain …
test(`whole-archive readers: ${N} orders, ${FILES} files, ${MODE ?? 'making the data'}`, async () => {
  const store = await import('../../src/lib/public-orders/store')
  const pdf = await import('../../src/lib/public-orders/pdf-store')
  const buckets = await import('../../src/lib/orders-buckets')
  const parties = await import('../../src/lib/public-orders/party-job-real')
  if (!MODE) {
    for (let i = 0; i < N; i += 20000) await store.appendOrders(Array.from({ length: Math.min(20000, N - i) }, (_, k) => { const j = i + k; return { id: `id-${j}`, caseNumber: `4-1001-26${String(1 + (j % 12)).padStart(2, '0')}/${j}`, instance: 'FIRST', result: 'R', court: 'Toshkent shahar iqtisodiy sudi', judge: `Judge ${j % 7}`, category: 'Shartnoma', pdfId: uuid(j), pdfName: `qaror_${j}.pdf`, pdfSize: 5000, courtType: 'ECONOMIC' as const } }))
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
    for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(dir, 'files', `${uuid(i)}.pdf`), '%PDF-1.4 stub')
    console.log('DATA READY', dir)
    return
  }
  gc()
  const base = process.memoryUsage().heapUsed
  let t = performance.now()
  // what a reader needs first: native = the index brought up to date (the orders and the files); plain = the list of orders and of files
  if (MODE === 'native') await (await import('../../src/lib/public-orders/library-index')).indexWithFiles()
  else await store.allOrders().then(async () => pdf.listPdfs())
  const cold = performance.now() - t
  t = performance.now()
  const b = await buckets.orderBuckets()
  let bytes = 0
  for (const [name, x] of b) if (name.startsWith('orders:')) bytes += (await x.render())?.length ?? 0
  const tb = performance.now() - t
  t = performance.now()
  const cases = await parties.listCases('all')
  const tc = performance.now() - t
  gc()
  const wasmMb = MODE === 'native' ? mb(((await import('../../src/lib/native/orders-index')).ordersIndex() as unknown as { x: { memory: WebAssembly.Memory } }).x.memory.buffer.byteLength) : 0
  console.log(`[${MODE}] wasm memory ${wasmMb} MB`)
  console.log(`[${MODE}] first load of orders + files: ${Math.round(cold)} ms · backup orders buckets (${mb(bytes)} MB of text): ${Math.round(tb)} ms · party cases (${cases.length}): ${Math.round(tc)} ms · JS heap held afterwards: +${mb(process.memoryUsage().heapUsed - base)} MB, rss ${mb(process.memoryUsage().rss)} MB`)
}, 900_000)
