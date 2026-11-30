/** Settings › Baza › «Kompyuterdagi maʼlumotlar»: the whole picture, not only sud.db. */
import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'data-map-'))
const j = (...p: string[]) => path.join(DIR, ...p)
process.env.SUD_DB = j('sud.db')
process.env.PUBLIC_ORDERS_DIR = j('orders')
process.env.PUBLIC_ORDERS_BACKUP_DIR = 'off'
process.env.SNAPSHOT_DIR = j('snaps')
process.env.CASE_STORE_DIR = j('cases')
process.env.DOC_TEMPLATES_DIR = j('tpl')
process.env.TELEGRAM_CONFIG_FILE = j('telegram.json')
process.env.VLM_CONFIG_FILE = j('vlm.json')
process.env.SUD_BACKUP_PASS_FILE = j('backup-pass.json')

const { dataMap } = await import('../data-map')
const { getDb, closeDb } = await import('../db')
afterAll(() => {
  closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

const ID1 = '86db779e-9ba9-41c3-8d1a-15e9ef0a5dfb'
const ID2 = 'bbde5da6-97c9-4be0-9740-b7bb9a2903c7'

describe('dataMap', () => {
  test('counts the orders archive (files), the database, the captcha pictures and the small files', async () => {
    fs.mkdirSync(j('orders', 'files'), { recursive: true })
    fs.mkdirSync(j('orders', 'shards'), { recursive: true })
    fs.writeFileSync(j('orders', 'files', `${ID1}.pdf`), Buffer.alloc(2000, 1))
    fs.writeFileSync(j('orders', 'files', `${ID2}.pdf`), Buffer.alloc(3000, 1))
    fs.writeFileSync(j('orders', 'shards', '0001.jsonl'), `{"id":"a","caseNumber":"4-1","pdfId":"${ID1}"}\n{"id":"b","caseNumber":"4-2","pdfId":"${ID2}"}\n{"id":"b","caseNumber":"4-2","pdfId":"${ID2}"}\n`)
    fs.mkdirSync(j('snaps'))
    fs.writeFileSync(j('snaps', '207275139.json'), '{}')
    fs.mkdirSync(j('tpl'))
    fs.writeFileSync(j('tpl', 'x.docx'), 'x')
    fs.writeFileSync(j('vlm.json'), '{}')
    const db = getDb()
    db.prepare('INSERT INTO captcha_solved (sha, site, answer, expr, png, solved_at) VALUES (?, ?, ?, ?, ?, ?)').run('s1', 'download', 5, '2+3', new Uint8Array(1000), 1)
    db.prepare('INSERT INTO bills (tin, number, pass, status, case_number, hay) VALUES (?, ?, 1, ?, ?, ?)').run('200248856', 'b1', 'PAID', '1-1', 'x')

    const m = await dataMap()
    expect(m.orders).toMatchObject({ records: 2, pdfs: 2, pdfBytes: 5000, hidden: 0, purged: 0 })
    expect(m.orders.dir).toBe(j('orders'))
    expect(m.sqlite).toMatchObject({ bills: 1, cases: 0, details: 0, captchaPictures: 1, captchaBytes: 1000 })
    expect(m.sqlite.bytes).toBeGreaterThan(0)
    expect(m.files.snapshots.n).toBe(1)
    expect(m.files.templates.n).toBe(1)
    expect(m.files.keys).toEqual({ vlm: true, telegram: false, backupPass: false })
    expect(m.telegram).toBeNull()
    expect(m.orders.mirror).toBeNull()
  })
})
