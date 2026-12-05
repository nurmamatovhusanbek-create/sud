// Benchmark of the Rust orders index at the archive sizes that matter. Run: bun test scripts/bench/orders-native.test.ts   (N=200000 bun test … for another size)
import { mock, test } from 'bun:test'
import { searchLibrary, type StoredOrder } from '../../src/core/public-orders'
mock.module('server-only', () => ({}))
const { ordersIndex } = await import('../../src/lib/native/orders-index')

const N = Number(process.env.N || 200000)
const rss = () => Math.round(process.memoryUsage().rss / 1048576)
const courts = ['Toshkent shahar iqtisodiy sudi', 'Samarqand viloyat iqtisodiy sudi', 'Andijon tumanlararo iqtisodiy sudi', 'Fargʻona viloyati iqtisodiy sudi']
const judges = ['Aliyev Bahodir Karimovich', 'Rustamova Dilfuza Anvarovna', 'Qodirov Sherzod Abdullayevich']
const cats = ['Shartnomaviy munosabatlardan kelib chiqadigan nizolar', 'Bank va moliya nizolari', 'Mulkiy huquqlar']
const uuid = (i: number) => `${i.toString(16).padStart(8, '0')}-0000-4000-8000-${(i * 7919).toString(16).padStart(12, '0')}`

test(`orders index, ${N} orders`, () => {
  const ix = ordersIndex()!
  ix.reset()
  const base = rss()
  const shards = 512
  const text: string[][] = Array.from({ length: shards }, () => [])
  const rows: StoredOrder[] = []
  for (let i = 0; i < N; i++) {
    const o: StoredOrder = { id: `id-${i}`, caseNumber: `4-1001-26${String(i % 30).padStart(2, '0')}/${i}`, instance: ['FIRST', 'APPEAL', 'CASSATION'][i % 3], result: 'FULFILLED', court: courts[i % 4], judge: judges[i % 3], category: cats[i % 3], pdfId: uuid(i), pdfName: `qaror_${i}.pdf`, pdfSize: 100000, courtType: 'ECONOMIC' }
    text[i % shards].push(JSON.stringify(o))
    rows.push(o)
  }
  const enc = new TextEncoder()
  const blobs = text.map((l) => enc.encode(l.join('\n') + '\n'))
  const afterGen = rss()
  let t = performance.now()
  blobs.forEach((b, s) => ix.ingestShard(s, b))
  console.log(`ingest ${N}: ${Math.round(performance.now() - t)} ms`)
  t = performance.now()
  ix.filesSet(Array.from({ length: N / 3 | 0 }, (_, i) => ({ id: uuid(i * 3), size: 1000, savedAt: 1.7e12 + i })))
  console.log(`files ${N / 3 | 0}: ${Math.round(performance.now() - t)} ms`)
  const st = ix.stats()
  console.log('stats', JSON.stringify(st))
  const heapFree = (globalThis as { gc?: () => void }).gc
  heapFree?.()
  console.log(`rss: before ${base} MB, generated rows (garbage) ${afterGen} MB, now ${rss()} MB (the JS test data above is still alive here: look at the wasm memory instead)`)
  const mem = (ix as unknown as { x: { memory: WebAssembly.Memory } }).x.memory
  console.log(`wasm memory: ${Math.round(mem.buffer.byteLength / 1048576)} MB for ${N} orders = ${Math.round((mem.buffer.byteLength / N))} bytes/order`)
  for (const q of ['', 'toshkent', '4-1001-2615/40333', 'rustamova']) {
    for (const status of ['never', 'all', 'saved'] as const) {
      t = performance.now()
      const r = ix.search({ qn: q.toUpperCase(), ql: q.toLowerCase(), searching: !!q, status, courtType: '', instance: '', offset: 0, limit: 25 })
      const ms = performance.now() - t
      t = performance.now()
      const saved = new Map<string, { size: number; savedAt: number }>()
      for (let i = 0; i < N; i += 3) saved.set(uuid(i).toLowerCase(), { size: 1000, savedAt: 1.7e12 + i / 3 })
      const mk = performance.now() - t
      t = performance.now()
      const js = searchLibrary(rows, saved, new Map(), { q, status, courtType: '', instance: '', offset: 0, limit: 25 })
      console.log(`q=${JSON.stringify(q).padEnd(20)} ${status.padEnd(6)} rust ${ms.toFixed(1).padStart(6)} ms | JS ${(performance.now() - t).toFixed(1).padStart(6)} ms (+${mk.toFixed(0)} ms to build its map) | total ${r.total}/${js.total}`)
    }
  }
  t = performance.now()
  const page = ix.search({ qn: '', ql: '', searching: false, status: 'all', courtType: '', instance: '', offset: 100000, limit: 25 })
  console.log(`deep page (offset 100000): ${(performance.now() - t).toFixed(1)} ms, ${page.items.length} items`)
  t = performance.now()
  ix.appendLines(7, enc.encode(JSON.stringify({ ...rows[0], id: 'brand-new', caseNumber: '4-1-2601/1' }) + '\n'))
  ix.search({ qn: '', ql: '', searching: false, status: 'all', courtType: '', instance: '', offset: 0, limit: 25 })
  console.log(`one appended order + first page: ${(performance.now() - t).toFixed(1)} ms`)
})
