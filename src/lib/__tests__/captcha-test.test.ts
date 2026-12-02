import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sud-captcha-test-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }))

const memory = await import('../captcha-memory')
const { testReader, exportPictures } = await import('../captcha-test')

const FIX = path.join(import.meta.dir, 'fixtures', 'captcha')
const pic = (name: string): string => fs.readFileSync(path.join(FIX, name)).toString('base64')
// real pictures of the site and the sum each shows
const PICTURES: Array<[string, number, string]> = [['2plus6.png', 8, '2+6'], ['4minus3.png', 1, '4-3'], ['6minus2.png', 4, '6-2'], ['9plus1.png', 10, '9+1']]

describe('the local reader on this computer\'s own picture base', () => {
  test('an empty base tests nothing', async () => {
    const r = await testReader()
    expect(r).toMatchObject({ stored: 0, tested: 0, correct: 0, accuracyPercent: 0 })
  })
  test('reads the stored pictures and counts the answers that equal the site-accepted ones', async () => {
    let t = 1000
    for (const [file, answer, expr] of PICTURES) memory.remember(memory.pictureKey(pic(file)), 'download', pic(file), answer, expr, t++)
    const r = await testReader(300)
    expect(r.stored).toBe(4)
    expect(r.tested).toBe(4)
    expect(r.correct).toBeGreaterThanOrEqual(3) // the reader is right on these real pictures (67 % on the site's own mix)
    expect(r.accuracyPercent).toBe(Math.round((r.correct / r.tested) * 100))
  })
  test('a WRONG stored answer shows up as a miss with what the picture said and what the reader read', async () => {
    memory.remember(memory.pictureKey(pic('8minus7-misread.png')), 'download', pic('8minus7-misread.png'), 99, '8-7', 5000)
    const r = await testReader(300)
    expect(r.misses.some((m) => m.expr === '8-7' && m.answer === 99)).toBe(true)
  })
})

describe('the export', () => {
  test('is a gzip of one JSON line per stored picture, with the answer, the sum and the picture', async () => {
    const chunks: Uint8Array[] = []
    const reader = exportPictures(2).getReader() // small pages: more than one
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    const text = zlib.gunzipSync(Buffer.concat(chunks)).toString('utf8').trim().split('\n')
    expect(text).toHaveLength(5)
    const first = JSON.parse(text[0]!) as { sha: string; answer: number; expr: string; png: string; site: string }
    expect(first).toMatchObject({ site: 'download', answer: 8, expr: '2+6' })
    expect(Buffer.from(first.png, 'base64').subarray(1, 4).toString('latin1')).toBe('PNG') // the picture itself, as stored
  })
})
