// Benchmark of the Qarorlar library search (core/public-orders searchLibrary) on synthetic orders.
// Run: bun scripts/bench/orders.ts 33283   (the owner's size, Dec 2026)   |   bun scripts/bench/orders.ts 200000   (the biggest court type)
import { searchLibrary, type StoredOrder } from '../../src/core/public-orders'
import fs from 'node:fs'
const N = Number(process.argv[2] || 200000)
const mem = () => Math.round(process.memoryUsage().rss / 1048576)
const courts = ['Toshkent shahar iqtisodiy sudi','Samarqand viloyat iqtisodiy sudi','Andijon tumanlararo iqtisodiy sudi','Fargʻona viloyati iqtisodiy sudi']
const judges = ['Aliyev Bahodir Karimovich','Rustamova Dilfuza Anvarovna','Qodirov Sherzod Abdullayevich']
const cats = ['Shartnomaviy munosabatlardan kelib chiqadigan nizolar','Bank va moliya nizolari','Mulkiy huquqlar']
const lines: string[] = []
const base = mem()
let orders: StoredOrder[] = []
for (let i = 0; i < N; i++) {
  const o: StoredOrder = { id: `id-${i}-${Math.random().toString(16).slice(2,10)}`, caseNumber: `4-1001-26${String(i%30).padStart(2,'0')}/${i}`, instance: ['FIRST','APPEAL','CASSATION'][i%3], result: 'Qanoatlantirildi', court: courts[i%4], judge: judges[i%3], category: cats[i%3], pdfId: `pdf-${Math.random().toString(16).slice(2,18)}${i}`, pdfName: `qaror_${i}.pdf`, pdfSize: 100000, courtType: 'ECONOMIC' }
  lines.push(JSON.stringify(o))
}
const text = lines.join('\n')
fs.writeFileSync('/tmp/sud-bench-shard.jsonl', text)
console.log('file MB', Math.round(text.length/1048576), 'rss before', base)
let t = performance.now()
const rows: StoredOrder[] = []
for (const l of text.split('\n')) rows.push(JSON.parse(l))
console.log('parse all ms', Math.round(performance.now()-t), 'rss MB', mem(), 'heap MB', Math.round(process.memoryUsage().heapUsed/1048576))
const saved = new Map<string,{size:number;savedAt:number}>()
for (let i = 0; i < rows.length; i += 3) saved.set(rows[i].pdfId.toLowerCase(), { size: 1, savedAt: i })
const history = new Map(saved)
for (const q of ['', 'toshkent', '4-1001-2615/40333', 'rustamova']) {
  for (const status of ['never','all'] as const) {
    t = performance.now()
    const r = searchLibrary(rows, saved, history, { q, status, courtType: '', instance: '', offset: 0, limit: 25 } as never)
    console.log(JSON.stringify(q), status, 'ms', Math.round(performance.now()-t), 'total', r.total)
  }
}
