/**
 * The flow of a company the bot's admin approved («Telegram orqali kuzatilayotgan»), end to end on the app's side:
 *  1. approving puts it on the list and scrapes NOTHING: the database has no row for it, the backup carries nothing for it, Kuzatuv does not watch it;
 *  2. when the person then starts the workflows in the app and the app has scraped it, EVERY kind of data the app stores for a company is a bucket of the backup (so the bot gets
 *     all of it: the bot scrapes nothing itself), and the backup notices the change (the fingerprint moves), so the automatic backup carries it;
 *  3. taking it off the list removes the list entry only: the scraped data and its buckets stay.
 */
import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-flow-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
process.env.CASE_STORE_DIR = path.join(DIR, 'cases')
process.env.PUBLIC_ORDERS_DIR = path.join(DIR, 'orders')
process.env.PUBLIC_ORDERS_BACKUP_DIR = path.join(DIR, 'orders-copy')
const dbm = await import('../db')
const cs = await import('../case-store')
const bk = await import('../db-buckets')
const ab = await import('../auto-backup')
const bl = await import('../bot-link')
const tw = await import('../telegram-watch')
const w = await import('../watch')

const TIN = '207324986'
const by = [{ id: 4242, name: 'ali' }]

beforeEach(() => {
  dbm.closeDb()
  for (const n of fs.readdirSync(DIR)) fs.rmSync(path.join(DIR, n), { force: true, recursive: true })
  cs.forgetCaseStoreMemory()
})
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

/** what the workflows leave in the database for one company: bills, found cases, a stored case page, the cases tried, the load state, the court lists and an upcoming hearing */
function scrape(): void {
  const db = dbm.getDb()
  db.prepare('INSERT INTO companies (tin, first_at, refreshed_at, last_added) VALUES (?, 100, 555, 4)').run(TIN)
  db.prepare('INSERT INTO bill_loads (tin, total_elements, total_pages, page_size, pass, pages_done, complete, stable, loaded_at) VALUES (?, 4, 1, 10000, 0, 1, 1, 1, 555)').run(TIN)
  db.prepare('INSERT INTO bills (tin, number, pass, status, issued, amount, case_number, ctype, kind, yymm, hay, cat, court) VALUES (?, ?, 0, ?, ?, 100, ?, ?, ?, ?, ?, ?, ?)').run(TIN, '1001', 'PAID', Date.parse('2026-03-01'), '2-1004-2603/1', 'civil', 'duty', 2603, 'c d', 'x', 'c')
  db.prepare('INSERT INTO found_cases (court, tin, num, yymm, status, hay, row, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('civil', TIN, '2-1004-2603/1', 2603, 's', 'h', JSON.stringify({ hearingDate: '20.12.2090', hearingTime: '10:00', hearingStage: 'first', caseStatus: 'Кўриб', plaintiff: 'P', defendant: 'D' }), 10)
  db.prepare('INSERT INTO tried (tin, num, t, found) VALUES (?, ?, 10, 1)').run(TIN, '2-1004-2603/1')
  db.prepare('INSERT INTO case_details (court, num, t, d) VALUES (?, ?, 10, ?)').run('civil', '2-1004-2603/1', new Uint8Array([1, 2, 3]))
  cs.writeFeed(TIN, 'civil|jadvalapi/CIVIL/findByTin', { t: 100, complete: true, items: [{ caseNumber: '2-1004-2601/77', status: 'x', plaintiff: 'P', defendant: 'D' } as never] })
}

test('approving scrapes nothing: not in the database, not in the backup, not watched by Kuzatuv', async () => {
  expect(await bl.watchCompany(TIN, true, 'ANOR MCHJ', by)).toEqual({ ok: true, note: '' })
  expect(tw.listTelegramWatch().map((e) => e.tin)).toEqual([TIN])
  expect(bk.listBuckets().filter((b) => b.includes(TIN))).toEqual([])
  expect(w.watchedTins({ enabled: true, intervalHours: 6, tins: null, recipients: [] })).toEqual([])
})

test('once the app has scraped it, every kind of its data is a bucket, and the backup notices', async () => {
  await bl.watchCompany(TIN, true, 'ANOR MCHJ', by)
  const before = ab.fingerprint()
  scrape()
  const names = bk.listBuckets()
  const kinds = new Set(names.filter((n) => n.includes(TIN) || n.startsWith('details:')).map((n) => n.split(':')[0]))
  // bills, found cases, the cases tried, the load state, the court lists, the locator and the upcoming hearings, and the case pages (by court and year)
  expect([...kinds].sort()).toEqual(['bills', 'details', 'found', 'hearings', 'index', 'lists', 'state', 'tried'])
  for (const n of names) expect(bk.renderBucket(n)).not.toBeNull() // every one of them renders
  expect(ab.fingerprint()).not.toBe(before) // the automatic backup sees new data
  // the company is known now: Kuzatuv (when it is on) will include it like any scraped company, exactly as before the Telegram list existed
  expect(w.watchedTins({ enabled: true, intervalHours: 6, tins: null, recipients: [] })).toEqual([TIN])
})

test('taking it off the list removes the entry only: the scraped data and its buckets stay', async () => {
  await bl.watchCompany(TIN, true, 'ANOR MCHJ', by)
  scrape()
  const buckets = bk.listBuckets()
  expect(await bl.watchCompany(TIN, false, '', [])).toEqual({ ok: true, note: '' })
  expect(tw.listTelegramWatch()).toEqual([])
  expect(bk.listBuckets()).toEqual(buckets)
})
