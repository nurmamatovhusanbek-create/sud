import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-cost-'))
const prev = { d: process.env.PUBLIC_ORDERS_DIR, b: process.env.PUBLIC_ORDERS_BACKUP_DIR }
process.env.PUBLIC_ORDERS_DIR = dir
process.env.PUBLIC_ORDERS_BACKUP_DIR = path.join(dir, 'bak')
afterAll(() => {
  process.env.PUBLIC_ORDERS_DIR = prev.d
  process.env.PUBLIC_ORDERS_BACKUP_DIR = prev.b
  fs.rmSync(dir, { recursive: true, force: true })
})

const uuid = (i: number) => `${i.toString(16).padStart(8, '0')}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const ord = (i: number) => ({ id: `o${i}`, caseNumber: `4-1001-26${String(i % 90).padStart(2, '0')}/${i}`, instance: 'FIRST', result: '', court: 'Sud', judge: 'J', category: 'C', pdfId: uuid(i), pdfName: `${i}.pdf`, pdfSize: 1, courtType: 'ECONOMIC' as const })

/** The Qarorlar page asks for the whole archive on every page turn and after every downloaded order. What it costs in FILE operations is what made it slow on a PC with thousands of orders (each file touched is milliseconds on Windows). */
describe('what the library read costs in file operations', () => {
  beforeAll(async () => {
    const { appendOrders } = await import('../store')
    await appendOrders(Array.from({ length: 600 }, (_, i) => ord(i)))
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
    for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(dir, 'files', `${uuid(i)}.pdf`), '%PDF-1.4 stub')
    // let the «just changed» window pass: a folder time that is only just old is not trusted (see RACY_MS)
    const old = new Date(Date.now() - 10_000)
    fs.utimesSync(path.join(dir, 'files'), old, old)
  })

  test('with nothing written, a second read touches no shard and no PDF', async () => {
    const { allOrders } = await import('../store')
    const { listPdfs } = await import('../pdf-store')
    await allOrders()
    await listPdfs()
    const read = spyOn(fsp, 'readFile')
    const stat = spyOn(fsp, 'stat')
    const readdir = spyOn(fsp, 'readdir')
    try {
      for (let i = 0; i < 5; i++) {
        expect((await allOrders()).length).toBe(600)
        expect((await listPdfs()).size).toBe(300)
      }
      const shardOrPdf = (c: unknown[][]) => c.filter(([p]) => /shards|files/.test(String(p)) && !/purged|hidden/.test(String(p)))
      expect(shardOrPdf(read.mock.calls)).toHaveLength(0)
      expect(readdir.mock.calls.filter(([p]) => /shards/.test(String(p)))).toHaveLength(0)
      // …and not one stat per file: at most the folder itself
      expect(shardOrPdf(stat.mock.calls).filter(([p]) => /\.(pdf|jsonl)$/.test(String(p)))).toHaveLength(0)
    } finally {
      read.mockRestore()
      stat.mockRestore()
      readdir.mockRestore()
    }
  })

  test('after one appended order only that order\'s shard is read again, and the order is there at once', async () => {
    const { allOrders, appendOrders, shardOf } = await import('../store')
    await allOrders()
    const read = spyOn(fsp, 'readFile')
    try {
      await appendOrders([ord(5000)])
      const all = await allOrders()
      expect(all.some((o) => o.id === 'o5000')).toBe(true)
      expect(all).toHaveLength(601)
      const shards = read.mock.calls.map(([p]) => String(p)).filter((p) => p.includes('shards'))
      expect(shards).toHaveLength(1)
      expect(shards[0]).toContain(shardOf(ord(5000).caseNumber).toString(16).padStart(3, '0'))
    } finally {
      read.mockRestore()
    }
  })

  test('after one saved PDF only that file is stat\'ed (the 300 others are not looked at again)', async () => {
    const { writePdf, listPdfs } = await import('../pdf-store')
    await listPdfs()
    const stat = spyOn(fsp, 'stat')
    try {
      await writePdf(uuid(7000), new TextEncoder().encode('%PDF-1.4 new'), { via: 'download' })
      const before = stat.mock.calls.length
      const list = await listPdfs()
      expect(list.get(uuid(7000))).toMatchObject({ size: 12 })
      const pdfStats = stat.mock.calls.slice(before).map(([p]) => String(p)).filter((p) => p.endsWith('.pdf'))
      expect(pdfStats).toHaveLength(1)
    } finally {
      stat.mockRestore()
    }
  })

  test('a file taken out by hand is noticed on the next read', async () => {
    const { listPdfs } = await import('../pdf-store')
    expect((await listPdfs()).has(uuid(3))).toBe(true)
    fs.rmSync(path.join(dir, 'files', `${uuid(3)}.pdf`))
    expect((await listPdfs()).has(uuid(3))).toBe(false)
  })

  test('the lookup by PDF id finds an order without scanning', async () => {
    const { orderByPdfId } = await import('../store')
    expect((await orderByPdfId(uuid(42).toUpperCase()))?.id).toBe('o42')
    expect(await orderByPdfId(uuid(99999))).toBeUndefined()
  })
})
