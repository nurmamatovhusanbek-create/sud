/** The download log is read by the Rust index from where it stopped: appended lines, a half-written line, a log replaced by hand, a log that shrank, and a module that traps. */
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const restore = (k: string, v: string | undefined) => {
  if (v === undefined) delete process.env[k]
  else process.env[k] = v
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-native-'))
let prev: { d?: string; b?: string } = {}
// the data folder is set when THIS file's tests start (not when it is loaded: every test file of the process is loaded first) and given back when they are done
beforeAll(() => {
  prev = { d: process.env.PUBLIC_ORDERS_DIR, b: process.env.PUBLIC_ORDERS_BACKUP_DIR }
  process.env.PUBLIC_ORDERS_DIR = dir
  process.env.PUBLIC_ORDERS_BACKUP_DIR = path.join(dir, 'bak')
})
afterAll(() => {
  restore('PUBLIC_ORDERS_DIR', prev.d)
  restore('PUBLIC_ORDERS_BACKUP_DIR', prev.b)
  fs.rmSync(dir, { recursive: true, force: true })
})
const uuid = (i: number) => `${i.toString(16).padStart(8, '0')}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const rec = (i: number, size = i) => JSON.stringify({ pdfId: uuid(i), size, savedAt: 1000 + i, name: `n${i}`, via: 'download' })
const log = path.join(dir, 'downloads.jsonl')

const setup = async () => {
  delete process.env.SUD_NATIVE // these tests are about the module: it is on whatever the process was started with
  const { ordersIndex, resetOrdersIndexForTests } = await import('@/lib/native/orders-index')
  resetOrdersIndexForTests()
  const ix = ordersIndex()!
  ix.reset()
  const pdf = await import('../pdf-store')
  return { ix, sync: () => pdf.syncLogNative(ix), seen: () => new Map([...ix.history()].flat().map((r) => [r.pdfId, r])) }
}

describe('the download log in the Rust index', () => {
  test('lines appended later are read from where it stopped; a record\'s last line wins', async () => {
    fs.rmSync(log, { force: true })
    const { sync, seen } = await setup()
    await sync()
    expect(seen().size).toBe(0) // no log yet
    fs.writeFileSync(log, [rec(1), rec(2)].join('\n') + '\n')
    await sync()
    expect([...seen().keys()].sort()).toEqual([uuid(1), uuid(2)])
    fs.appendFileSync(log, [rec(3), rec(1, 999)].join('\n') + '\n')
    await sync()
    expect(seen().size).toBe(3)
    expect(seen().get(uuid(1))!.size).toBe(999)
  })

  test('a half-written last line is read when it is finished, and never counted before', async () => {
    const { sync, seen } = await setup()
    fs.writeFileSync(log, rec(1) + '\n' + rec(2).slice(0, 30))
    await sync()
    expect([...seen().keys()]).toEqual([uuid(1)])
    fs.appendFileSync(log, rec(2).slice(30) + '\n' + rec(3) + '\n')
    await sync()
    expect([...seen().keys()].sort()).toEqual([uuid(1), uuid(2), uuid(3)])
  })

  test('a log replaced by hand, even by one of the same length, is read again from the start', async () => {
    const { sync, seen } = await setup()
    fs.writeFileSync(log, [rec(1), rec(2)].join('\n') + '\n')
    await sync()
    expect(seen().size).toBe(2)
    const other = [rec(3), rec(4)].join('\n') + '\n'
    expect(other.length).toBe(fs.statSync(log).size)
    const t = new Date(Date.now() + 5000)
    fs.writeFileSync(log, other)
    fs.utimesSync(log, t, t)
    await sync()
    expect([...seen().keys()].sort()).toEqual([uuid(3), uuid(4)])
  })

  test('a log that shrank is read again from the start', async () => {
    const { sync, seen } = await setup()
    fs.writeFileSync(log, [rec(1), rec(2), rec(3)].join('\n') + '\n')
    await sync()
    expect(seen().size).toBe(3)
    fs.writeFileSync(log, rec(9) + '\n')
    await sync()
    expect([...seen().keys()]).toEqual([uuid(9)])
  })

  test('a log that was deleted empties the view', async () => {
    const { sync, seen } = await setup()
    fs.writeFileSync(log, rec(1) + '\n')
    await sync()
    fs.rmSync(log)
    await sync()
    expect(seen().size).toBe(0)
  })

  test('lines that are not records the app accepts are skipped', async () => {
    const { sync, seen } = await setup()
    fs.writeFileSync(log, ['not json', JSON.stringify({ pdfId: 'bad id', size: 1, savedAt: 1 }), JSON.stringify({ pdfId: uuid(1), size: 'x', savedAt: 1 }), rec(2)].join('\n') + '\n')
    await sync()
    expect([...seen().keys()]).toEqual([uuid(2)])
  })
})

describe('a module that traps is retired, and the page goes on the plain way', () => {
  test('after a trap ordersIndex() answers null', async () => {
    delete process.env.SUD_NATIVE
    const { ordersIndex, resetOrdersIndexForTests } = await import('@/lib/native/orders-index')
    resetOrdersIndexForTests()
    const ix = ordersIndex()!
    // a call with a pointer outside the module's memory traps inside the module
    expect(() => (ix as unknown as { x: { ox_ingest_shard: (a: number, b: number, c: number) => number } }).x.ox_ingest_shard(1, 0x7fffff00, 100000)).toThrow()
    expect(ix.broken).toBe(true)
    expect(ordersIndex()).toBeNull()
    resetOrdersIndexForTests()
    expect(ordersIndex()).not.toBeNull()
  })
})
