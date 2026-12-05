// Benchmark of the party-name matching (core/order-parties). Run: bun scripts/bench/names.ts
import { searchTerms, legalFormOf, matchOrginfo, splitParties } from '../../src/core/order-parties'
const fold = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ')
const names = ['"GARANT BANK" AKSIYADORLIK JAMIYATI', 'IMPEX-INSURANCE MCHJ', 'Вiznesni Rivоjlantirish Bаnki', 'ЧЭКИ "INVEST FINANCE BANK" АТБ СЕРГЕЛИ ФИЛИАЛИ', 'Namangan davlat soliq inspeksiyasi', 'DAR LYUKS XK', 'Rustamov Bahodir Karimovich', '"ERIELL" MCHJ']
const N = 40000
let t = performance.now(); let x = 0
for (let i = 0; i < N; i++) { x += searchTerms(names[i % names.length] + ' ' + i).length }
console.log('searchTerms per call µs', ((performance.now() - t) * 1000 / N).toFixed(1))
t = performance.now()
for (let i = 0; i < N; i++) { x += legalFormOf(names[i % names.length]).length }
console.log('legalFormOf µs', ((performance.now() - t) * 1000 / N).toFixed(1))
t = performance.now()
for (let i = 0; i < N; i++) { x += fold(names[i % names.length] + ' ' + i).length }
console.log('fold µs', ((performance.now() - t) * 1000 / N).toFixed(1))
const hits = Array.from({ length: 30 }, (_, i) => ({ tin: String(200000000 + i), name: names[i % names.length] + ' ' + i, status: 'active' })) as never
t = performance.now()
for (let i = 0; i < N; i++) { x += matchOrginfo(names[i % names.length], hits).kind ? 1 : 0 }
console.log('matchOrginfo(30 hits) µs', ((performance.now() - t) * 1000 / N).toFixed(1), x > 0)
