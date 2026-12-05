import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-seed-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
process.env.CASE_STORE_DIR = DIR
const dbm = await import('../db')
const tw = await import('../telegram-watch')
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

describe('the companies the app already held are put on the Telegram list once', () => {
  test('every company of the database goes on, with nobody who asked; a second call and a removal are final', () => {
    const db = dbm.getDb()
    for (const t of ['200000001', '200000002', '200000003']) db.prepare('INSERT OR IGNORE INTO companies (tin, first_at) VALUES (?, 1)').run(t)
    expect(tw.listTelegramWatch()).toEqual([])
    expect(tw.seedTelegramWatchOnce(1000)).toBe(3)
    expect(tw.telegramBrief().map((e) => e.tin).sort()).toEqual(['200000001', '200000002', '200000003'])
    expect(tw.telegramBrief().every((e) => e.by.length === 0)).toBe(true)
    // the person takes one off in the bot: it stays off, and a later company is NOT swept in by the seed
    expect(tw.removeTelegramWatch('200000002')).toBe(true)
    db.prepare('INSERT OR IGNORE INTO companies (tin, first_at) VALUES (?, 2)').run('200000004')
    expect(tw.seedTelegramWatchOnce(2000)).toBe(0)
    expect(tw.telegramBrief().map((e) => e.tin).sort()).toEqual(['200000001', '200000003'])
  })
})
