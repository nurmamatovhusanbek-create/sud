/**
 * The Qarorlar page answered by the Rust index and by the plain TypeScript, on the SAME data folder, must give the same answer: the first read, and after the folder changed
 * (an order appended, a PDF saved, a PDF deleted by hand, orders cleared and removed, the download log grown). Also: with the module off the page still works.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-native-'))
let prev: { d?: string; b?: string; db?: string; n?: string } = {}
const restore = (k: string, v: string | undefined) => {
  if (v === undefined) delete process.env[k]
  else process.env[k] = v
}
// the data folder is set when THIS file's tests start (every test file of the process is loaded first) and given back when they are done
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
  // the module state belongs to the whole test process: leave it as found (on), not as the last «off» test left it
  void import('@/lib/native/load').then((m) => m.resetNativeForTests())
  void import('@/lib/native/orders-index').then((m) => m.resetOrdersIndexForTests())
  fs.rmSync(dir, { recursive: true, force: true })
})

const uuid = (i: number) => `${i.toString(16).padStart(8, '0')}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const ord = (i: number) => ({
  id: `o${i}`,
  caseNumber: `4-1001-26${String(i % 40).padStart(2, '0')}/${i % 70}`,
  instance: ['FIRST', 'APPEAL', 'CASSATION'][i % 3],
  result: i % 2 ? 'FULFILLED' : 'REFUSED',
  court: i % 2 ? 'Toshkent shahar iqtisodiy sudi' : 'Самарқанд вилояти суди',
  judge: `Judge ${i % 5}`,
  category: 'Shartnoma',
  pdfId: uuid(i),
  pdfName: `qaror ${i}.pdf`,
  pdfSize: 100 + i,
  courtType: (['ECONOMIC', 'CIVIL'] as const)[i % 2],
})

let GET: (req: Request) => Promise<Response>
const modules = async () => ({
  store: await import('../store'),
  pdf: await import('../pdf-store'),
  hidden: await import('../hidden-store'),
  purged: await import('../purged-store'),
  load: await import('@/lib/native/load'),
  idx: await import('@/lib/native/orders-index'),
})

async function ask(native: boolean, qs: string): Promise<unknown> {
  const m = await modules()
  if (native) delete process.env.SUD_NATIVE
  else process.env.SUD_NATIVE = '0'
  m.load.resetNativeForTests()
  m.idx.resetOrdersIndexForTests()
  m.store.resetOrdersMemo()
  m.pdf.resetPdfList()
  const r = await GET(new Request(`http://localhost:3000/api/public-orders/library?${qs}`, { headers: { host: 'localhost:3000' } }))
  expect(r.status).toBe(200)
  return (await r.json()).data
}

/** the same URL asked both ways, from nothing (a first read) */
async function same(qs: string) {
  const a = await ask(true, qs)
  const b = await ask(false, qs)
  expect(a).toEqual(b)
  return a as { total: number; items: Array<{ id: string; state: string }>; counts: Record<string, number>; savedPdfs: number; stored: number }
}

const URLS = ['', 'status=never', 'status=saved', 'status=gone', 'status=hidden', 'status=all&size=100&page=2', 'q=toshkent', 'q=%D1%81%D0%B0%D0%BC%D0%B0%D1%80%D49', 'q=4-1001-2603', 'q=judge+3&status=never', 'court=CIVIL&instance=APPEAL', 'q=qaror+12&size=5&page=3']

beforeAll(async () => {
  GET = (await import('@/app/api/public-orders/library/route')).GET as never
  const m = await modules()
  await m.store.appendOrders(Array.from({ length: 300 }, (_, i) => ord(i)))
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
  for (let i = 0; i < 120; i++) fs.writeFileSync(path.join(dir, 'files', `${uuid(i)}.pdf`), `%PDF-1.4 stub ${i}`)
  // the download log: some of the saved files, and some that were saved once and are gone now
  const lines = [...Array.from({ length: 60 }, (_, i) => i), ...Array.from({ length: 25 }, (_, i) => 200 + i)].map((i) => JSON.stringify({ pdfId: uuid(i), size: 50 + i, savedAt: 1_700_000_000_000 + i, name: 'x', via: 'download' }))
  fs.writeFileSync(path.join(dir, 'downloads.jsonl'), lines.join('\n') + '\n')
  await m.hidden.setHidden('hide', [uuid(1), uuid(150), uuid(230)])
  await m.purged.purgeOrders([{ pdfId: uuid(5), caseNumber: ord(5).caseNumber }, { pdfId: uuid(250), caseNumber: ord(250).caseNumber }])
})

describe('the library page: Rust index and plain TypeScript agree', () => {
  test('the module is there', async () => {
    delete process.env.SUD_NATIVE // these tests compare the module with the plain way: it is on whatever the process was started with
    const m = await modules()
    m.idx.resetOrdersIndexForTests()
    expect(m.idx.ordersIndex()).not.toBeNull()
  })
  for (const qs of URLS) {
    test(`first read: ?${qs}`, async () => {
      await same(qs)
    })
  }
  test('the numbers are what the data says', async () => {
    const r = await same('status=all&size=100')
    expect(r.stored).toBe(298) // two removed
    expect(r.savedPdfs).toBe(120)
    expect(r.counts.hidden).toBe(3)
    expect(r.counts.saved + r.counts.gone + r.counts.never).toBe(r.counts.all)
  })

  test('after the folder changed: an order appended, a PDF saved, one deleted by hand, more cleared and removed', async () => {
    const m = await modules()
    // one index stays alive from here on, to see the INCREMENTAL paths (the earlier reads each started from nothing)
    delete process.env.SUD_NATIVE
    m.load.resetNativeForTests()
    m.idx.resetOrdersIndexForTests()
    m.store.resetOrdersMemo()
    m.pdf.resetPdfList()
    const live = async (qs: string) => (await (await GET(new Request(`http://localhost:3000/api/public-orders/library?${qs}`, { headers: { host: 'localhost:3000' } }))).json()).data
    const before = await live('status=all&size=100')
    expect(before.savedPdfs).toBe(120)

    fs.rmSync(path.join(dir, 'files', `${uuid(2)}.pdf`)) // taken out by hand: the next read notices it (the folder's time moved and the app wrote nothing)
    expect((await live('status=all&size=100')).savedPdfs).toBe(119)
    await m.store.appendOrders([ord(900), ord(901)])
    await m.pdf.writePdf(uuid(900), new TextEncoder().encode('%PDF-1.4 new one'), { via: 'download' })
    await m.hidden.setHidden('hide', [uuid(3), uuid(901)])
    await m.hidden.setHidden('restore', [uuid(1)])
    await m.purged.purgeOrders([{ pdfId: uuid(10), caseNumber: ord(10).caseNumber }])
    fs.appendFileSync(path.join(dir, 'downloads.jsonl'), JSON.stringify({ pdfId: uuid(901), size: 9, savedAt: 1_800_000_000_000, name: 'late', via: 'import' }) + '\n')
    const old = new Date(Date.now() - 10_000) // «just changed» is not trusted for a moment (RACY_MS): let it pass
    fs.utimesSync(path.join(dir, 'files'), old, old)

    const nativeAnswers: Record<string, unknown> = {}
    for (const qs of URLS) nativeAnswers[qs] = await live(qs)
    const after = (await live('status=all&size=100')) as { stored: number; savedPdfs: number }
    expect(after.savedPdfs).toBe(120) // +1 saved, −1 deleted
    expect(after.stored).toBe(298 + 2 - 1)
    // the plain way, from nothing, on the same folder
    for (const qs of URLS) expect(await ask(false, qs)).toEqual(nativeAnswers[qs])
  })

  test('after the app\'s own writes the folder of PDFs is NOT read whole again; a change by hand is still noticed', async () => {
    const m = await modules()
    delete process.env.SUD_NATIVE
    m.load.resetNativeForTests()
    m.idx.resetOrdersIndexForTests()
    m.store.resetOrdersMemo()
    m.pdf.resetPdfList()
    const live = async () => (await (await GET(new Request('http://localhost:3000/api/public-orders/library?status=all&size=5', { headers: { host: 'localhost:3000' } }))).json()).data
    const first = await live() // the whole folder, once
    const old = new Date(Date.now() - 10_000)
    fs.utimesSync(path.join(dir, 'files'), old, old)
    const readdir = spyOn(fsp, 'readdir')
    const stat = spyOn(fsp, 'stat')
    try {
      for (let i = 0; i < 4; i++) {
        await m.pdf.writePdf(uuid(5000 + i), new TextEncoder().encode(`%PDF-1.4 own ${i}`), { via: 'download' })
        const r = await live()
        expect(r.savedPdfs).toBe(first.savedPdfs + i + 1)
      }
      expect(readdir.mock.calls.filter(([p]) => /files$/.test(String(p)))).toHaveLength(0)
      // only the new files were looked at, never the hundred others
      expect(stat.mock.calls.map(([p]) => String(p)).filter((p) => p.endsWith('.pdf'))).toHaveLength(4 + 4) // writePdf's own check of its file + the index's look, per file
    } finally {
      readdir.mockRestore()
      stat.mockRestore()
    }
    // a file taken out by hand: the folder's time moves with nothing written by the app, so the folder is read whole
    const gone = (await live()).savedPdfs
    fs.rmSync(path.join(dir, 'files', `${uuid(5000)}.pdf`))
    expect((await live()).savedPdfs).toBe(gone - 1)
  })

  test('with the module off the page still answers (the plain way)', async () => {
    const r = (await ask(false, 'status=all')) as { total: number }
    expect(r.total).toBeGreaterThan(0)
  })
})
