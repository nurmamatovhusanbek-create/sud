/**
 * The SQLite adapter (lib/db): opens, migrates, wraps transactions, survives a damaged file, and says which driver it uses.
 */
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'db-'))
const FILE = path.join(DIR, 'sud.db')
process.env.SUD_DB = FILE
const dbm = await import('../db')

beforeEach(() => {
  dbm.closeDb()
  for (const n of fs.readdirSync(DIR)) fs.rmSync(path.join(DIR, n), { force: true })
})
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

describe('open and migrate', () => {
  test('creates the file, applies the schema, names the driver (Bun runs the tests)', () => {
    const db = dbm.getDb()
    expect(db.driver).toBe('bun:sqlite')
    expect(fs.existsSync(FILE)).toBe(true)
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name)
    expect(tables).toEqual(expect.arrayContaining(['bills', 'bill_loads', 'found_cases', 'tried', 'case_details', 'meta']))
    expect(Number(db.prepare('PRAGMA user_version').get()?.user_version)).toBe(13)
    expect(String(db.prepare('PRAGMA journal_mode').get()?.journal_mode)).toBe('wal')
  })

  test('migration 12 forgets the STIRs taken on a weak claim (part of the name, the brand word, a liquidated registration) and keeps the exact ones', () => {
    const db = dbm.getDb()
    const addCase = (n: string, conf: string, tin: string) => {
      db.prepare("INSERT INTO order_party_cases (case_number, court, state, at) VALUES (?, 'economic', 'done', 1)").run(n)
      db.prepare("INSERT INTO order_parties (case_number, role, idx, name, fold, kind, tin, conf) VALUES (?, 'defendant', 0, 'X MCHJ', 'x', 'company', ?, ?)").run(n, tin, conf)
    }
    addCase('2-1-25/1', 'exact', '111111111')
    addCase('2-1-25/2', 'brand', '222222222')
    addCase('2-1-25/3', 'partial', '333333333')
    addCase('2-1-25/4', 'liquidated', '444444444')
    db.prepare("INSERT INTO party_names (fold, name, tin, conf, at) VALUES ('a', 'A', '111111111', 'exact', 1), ('b', 'B', '222222222', 'brand', 1), ('c', 'C', '333333333', 'partial', 1)").run()
    db.exec('PRAGMA user_version = 11') // as if the file was made by the version before
    dbm.closeDb()
    const again = dbm.getDb()
    expect(again.prepare('SELECT case_number FROM order_party_cases ORDER BY case_number').all().map((r) => r.case_number)).toEqual(['2-1-25/1'])
    expect(again.prepare('SELECT case_number FROM order_parties ORDER BY case_number').all().map((r) => r.case_number)).toEqual(['2-1-25/1'])
    expect(again.prepare('SELECT fold FROM party_names ORDER BY fold').all().map((r) => r.fold)).toEqual(['a'])
  })

  test('migration 13 marks the cases that hold a name nobody could settle as «to look at again», forgets those names, and leaves settled ones alone', () => {
    const db = dbm.getDb()
    const addCase = (n: string, conf: string, tin: string, kind = 'company') => {
      db.prepare("INSERT INTO order_party_cases (case_number, court, state, at) VALUES (?, 'economic', 'done', 5)").run(n)
      db.prepare("INSERT INTO order_parties (case_number, role, idx, name, fold, kind, tin, conf) VALUES (?, 'defendant', 0, 'X MCHJ', 'x', ?, ?, ?)").run(n, kind, tin, conf)
    }
    addCase('2-1-26/1', 'exact', '111111111')
    addCase('2-1-26/2', 'none', '')
    addCase('2-1-26/3', 'ambiguous', '')
    addCase('2-1-26/4', '', '', 'person')
    db.prepare("INSERT INTO party_names (fold, name, tin, conf, at) VALUES ('a', 'A', '111111111', 'exact', 1), ('b', 'B', '', 'none', 1), ('c', 'C', '', 'ambiguous', 1)").run()
    db.exec('PRAGMA user_version = 12')
    dbm.closeDb()
    const again = dbm.getDb()
    expect(again.prepare('SELECT case_number, state, at FROM order_party_cases ORDER BY case_number').all().map((r) => `${r.case_number} ${r.state} ${r.at}`)).toEqual(['2-1-26/1 done 5', '2-1-26/2 error 0', '2-1-26/3 error 0', '2-1-26/4 done 5'])
    expect(again.prepare('SELECT COUNT(*) n FROM order_parties').get()?.n).toBe(4) // the parties stay until the new look replaces them
    expect(again.prepare('SELECT fold FROM party_names ORDER BY fold').all().map((r) => r.fold)).toEqual(['a'])
  })

  test('one connection per process; opening again does not migrate twice', () => {
    expect(dbm.getDb()).toBe(dbm.getDb())
    dbm.getDb().prepare('INSERT INTO meta VALUES (?, ?)').run('k', 'v')
    dbm.closeDb()
    expect(dbm.getDb().prepare('SELECT v FROM meta WHERE k = ?').get('k')?.v).toBe('v') // survived the reopen
  })
})

describe('statements and transactions', () => {
  test('all / get / run, a missing row is undefined, blobs come back as bytes', () => {
    const db = dbm.getDb()
    db.prepare('INSERT INTO case_details VALUES (?, ?, ?, ?)').run('civil', '2-1-2101/1', 5, new Uint8Array([1, 2, 3]))
    expect(db.prepare('SELECT t FROM case_details WHERE court = ? AND num = ?').get('civil', '2-1-2101/1')?.t).toBe(5)
    expect(db.prepare('SELECT t FROM case_details WHERE court = ? AND num = ?').get('civil', 'nope')).toBeUndefined()
    const blob = db.prepare('SELECT d FROM case_details').get()?.d as Uint8Array
    expect([...blob]).toEqual([1, 2, 3])
    expect(db.prepare('DELETE FROM case_details').run().changes).toBe(1)
  })

  test('a transaction commits as one, rolls back on an error, and nested calls join the outer one', () => {
    const db = dbm.getDb()
    const count = () => Number(db.prepare("SELECT COUNT(*) c FROM meta WHERE k IN ('a', 'b', 'c', 'd')").get()?.c)
    db.transaction(() => {
      db.prepare('INSERT INTO meta VALUES (?, ?)').run('a', '1')
      db.transaction(() => db.prepare('INSERT INTO meta VALUES (?, ?)').run('b', '2'))
    })
    expect(count()).toBe(2)
    expect(() =>
      db.transaction(() => {
        db.prepare('INSERT INTO meta VALUES (?, ?)').run('c', '3')
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(count()).toBe(2) // nothing of the failed one stayed
    db.transaction(() => db.prepare('INSERT INTO meta VALUES (?, ?)').run('d', '4')) // and the connection is usable afterwards
    expect(count()).toBe(3)
  })
})

describe('a damaged file', () => {
  test('is set aside and a fresh database is made; the reason is kept for Settings', () => {
    fs.writeFileSync(FILE, Buffer.from('this is not a sqlite file at all, just text'.repeat(200)))
    const db = dbm.getDb()
    expect(Number(db.prepare('SELECT COUNT(*) c FROM bills').get()?.c)).toBe(0)
    expect(fs.readdirSync(DIR).some((n) => n.startsWith('sud.db.corrupt-'))).toBe(true)
    expect(dbm.lastRecovery()).toContain('shikastlangan')
  })

  test('a healthy file is not touched and reports no recovery', () => {
    dbm.getDb()
    dbm.closeDb()
    dbm.getDb()
    expect(dbm.lastRecovery()).toBeNull()
    expect(fs.readdirSync(DIR).some((n) => n.includes('corrupt'))).toBe(false)
  })
})

describe('backup', () => {
  test('VACUUM INTO writes a consistent, openable copy while the app keeps its connection', () => {
    const db = dbm.getDb()
    db.prepare('INSERT INTO meta VALUES (?, ?)').run('x', 'y')
    const copy = path.join(DIR, 'copy.db')
    dbm.backupTo(copy)
    expect(fs.statSync(copy).size).toBeGreaterThan(0)
    const { Database } = createRequire(import.meta.url)('bun:sqlite') as { Database: new (p: string) => { prepare: (s: string) => { get: (k: string) => { v: string } }; close: () => void } }
    const c = new Database(copy)
    expect(c.prepare('SELECT v FROM meta WHERE k = ?').get('x').v).toBe('y')
    c.close()
    db.prepare('INSERT INTO meta VALUES (?, ?)').run('z', 'w') // the live connection still works
  })
})

describe('case_details.yymm (computed by the database)', () => {
  test('equals registeredKey for real numbers and is -1 for odd ones', async () => {
    const { registeredKey } = await import('../../core/bill-cases')
    const db = dbm.getDb()
    const nums = ['2-1004-2603/8020', '4-1001-2505/3', '2-1004-2101/2', '1-1001-0001/9', 'garbage', '2-1004-26/8', '']
    const ins = db.prepare('INSERT INTO case_details (court, num, t, d) VALUES (?, ?, 1, ?)')
    for (const n of nums) ins.run('civil', n, new Uint8Array([1]))
    for (const n of nums) {
      const r = db.prepare('SELECT yymm FROM case_details WHERE court = ? AND num = ?').get('civil', n)
      expect(Number(r?.yymm)).toBe(registeredKey(n))
    }
  })
})
