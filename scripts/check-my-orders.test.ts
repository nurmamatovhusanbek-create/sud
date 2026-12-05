// «Does the Rust index read MY archive the way the old code did?»  A read-only check on the owner's real orders folder.
//   bun test scripts/check-my-orders.test.ts                      (the default folder: ~/.sud-tizimi/public-orders)
//   SRC=D:\path\to\public-orders bun test scripts/check-my-orders.test.ts
// Nothing in SRC is changed: the metadata (shards, logs, cleared / purged lists) is COPIED to a temporary folder, and the PDFs are replaced there by tiny stand-ins with the
// same names and times, so the list of files is the same without copying gigabytes. Then the Qarorlar page is asked both ways (Rust index, plain TypeScript) and the backup's
// orders buckets are rendered both ways; every answer must be the same.
import { afterAll, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const SRC = process.env.SRC || path.join(os.homedir(), '.sud-tizimi', 'public-orders')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-my-orders-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

function copyMeta(): { shards: number; files: number } {
  let files = 0
  let shards = 0
  for (const e of fs.readdirSync(SRC, { withFileTypes: true })) {
    if (e.name === 'files') continue
    fs.cpSync(path.join(SRC, e.name), path.join(tmp, e.name), { recursive: true })
    if (e.name === 'shards') shards = fs.readdirSync(path.join(SRC, 'shards')).length
  }
  const from = path.join(SRC, 'files')
  if (fs.existsSync(from)) {
    fs.mkdirSync(path.join(tmp, 'files'))
    for (const n of fs.readdirSync(from)) {
      const st = fs.statSync(path.join(from, n))
      const f = path.join(tmp, 'files', n)
      fs.writeFileSync(f, '%PDF-1.4 stand-in')
      fs.utimesSync(f, st.atime, st.mtime) // the same «saved at»
      files++
    }
  }
  return { shards, files }
}

test('my archive: the Rust index and the plain way give the same Qarorlar pages and the same backup buckets', async () => {
  if (!fs.existsSync(SRC)) throw new Error(`no orders folder at ${SRC} (set SRC=…)`)
  const seen = copyMeta()
  process.env.PUBLIC_ORDERS_DIR = tmp
  process.env.PUBLIC_ORDERS_BACKUP_DIR = path.join(tmp, '_bak')
  process.env.SUD_DB = path.join(tmp, '_check.db')
  const store = await import('../src/lib/public-orders/store')
  const pdf = await import('../src/lib/public-orders/pdf-store')
  const load = await import('../src/lib/native/load')
  const nat = await import('../src/lib/native/orders-index')
  const { GET } = await import('../src/app/api/public-orders/library/route')
  const { orderBuckets, orderBucketsPlain } = await import('../src/lib/orders-buckets')

  const ask = async (native: boolean, qs: string) => {
    if (native) delete process.env.SUD_NATIVE
    else process.env.SUD_NATIVE = '0'
    load.resetNativeForTests()
    nat.resetOrdersIndexForTests()
    store.resetOrdersMemo()
    pdf.resetPdfList()
    const r = await GET(new Request(`http://localhost:3000/api/public-orders/library?${qs}`, { headers: { host: 'localhost:3000' } }))
    expect(r.status).toBe(200)
    return (await r.json()).data as { total: number; stored: number; savedPdfs: number; counts: Record<string, number>; items: unknown[] }
  }

  const base = await ask(true, 'status=all&size=100')
  console.log(`[check] ${seen.shards} shard files, ${seen.files} PDF files → ${base.stored} orders stored, ${base.savedPdfs} PDFs counted, counts ${JSON.stringify(base.counts)}`)
  expect(base.stored).toBeGreaterThan(0)
  const urls = ['', 'status=never', 'status=saved', 'status=gone', 'status=hidden', 'status=all&size=100&page=3', 'status=never&size=100&page=40', 'q=2615', 'q=4-1001', 'q=toshkent', 'q=%D1%82%D0%BE%D1%88%D0%BA%D0%B5%D0%BD%D1%82', 'q=sudi&status=saved', 'court=ECONOMIC&instance=APPEAL', 'court=CIVIL&status=never']
  let same = 0
  for (const qs of urls) {
    const a = await ask(true, qs)
    const b = await ask(false, qs)
    expect(a).toEqual(b)
    same++
  }
  console.log(`[check] ${same} Qarorlar queries: identical both ways`)

  // the backup: every orders bucket, byte for byte
  delete process.env.SUD_NATIVE
  load.resetNativeForTests()
  nat.resetOrdersIndexForTests()
  store.resetOrdersMemo()
  pdf.resetPdfList()
  const native = await orderBuckets()
  const nativeBytes = new Map<string, Buffer | null>()
  for (const [k, v] of native) if (k.startsWith('orders:')) nativeBytes.set(k, await v.render())
  const nativeNames = [...native.keys()]
  process.env.SUD_NATIVE = '0'
  load.resetNativeForTests()
  nat.resetOrdersIndexForTests()
  store.resetOrdersMemo()
  pdf.resetPdfList()
  const plain = await orderBucketsPlain()
  expect(nativeNames).toEqual([...plain.keys()])
  let rows = 0
  for (const [k, bytes] of nativeBytes) {
    const p = (await plain.get(k)!.render())!
    expect(bytes && Buffer.compare(bytes, p) === 0).toBe(true)
    rows += plain.get(k)!.rows
  }
  console.log(`[check] ${nativeBytes.size} backup order buckets (${rows} lines): byte for byte the same, so nothing is uploaded again`)
}, 600_000)
