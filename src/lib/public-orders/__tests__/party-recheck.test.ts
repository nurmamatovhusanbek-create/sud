import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ResolvedParty } from '@/core/order-parties'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'party-recheck-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
process.env.CASE_STORE_DIR = DIR
process.env.PUBLIC_ORDERS_DIR = path.join(DIR, 'orders')
process.env.PUBLIC_ORDERS_BACKUP_DIR = path.join(DIR, 'orders-copy')
const dbm = await import('../../db')
const { saveCase, recheckUnconfirmed, partiesStats } = await import('../party-store')
const { listCases, dueCase } = await import('../party-job-real')
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

const P = (role: ResolvedParty['role'], name: string, o: Partial<ResolvedParty> = {}): ResolvedParty => ({ role, name, fold: name.toLowerCase(), idx: 0, tin: '', kind: 'company', tinSrc: '', conf: '', orgName: '', ...o })

describe('the run over the cases «Aniqlanmaganlarni qayta tekshirish» marked', () => {
  test('lists exactly the marked cases (due at once), not the settled ones and not the ones that failed on their own', async () => {
    saveCase('2-1-28/1', 'economic', [P('plaintiff', 'OK MCHJ', { tin: '111111111', tinSrc: 'orginfo', conf: 'exact' })], 'done')
    saveCase('2-1-28/2', 'economic', [P('plaintiff', 'NOBODY MCHJ', { conf: 'none' })], 'done')
    saveCase('2-1-28/3', 'civil', [P('defendant', 'TWO MCHJ', { conf: 'ambiguous' })], 'done')
    saveCase('2-1-28/4', 'economic', [], 'error', 'sayt xatosi', Date.now()) // a failure of its own, asked again later by itself
    expect(await listCases('recheck')).toEqual([])
    expect(partiesStats()).toMatchObject({ failed: 1, marked: 0 })
    recheckUnconfirmed()
    expect(await listCases('recheck')).toEqual([
      { caseNumber: '2-1-28/2', court: 'economic' },
      { caseNumber: '2-1-28/3', court: 'civil' },
    ])
    expect(dueCase('2-1-28/2') && dueCase('2-1-28/3')).toBe(true)
    expect(dueCase('2-1-28/1')).toBe(false)
    // the card tells «belgilangan» apart from «keyinroq qayta uriniladigan»
    expect(partiesStats()).toMatchObject({ failed: 1, marked: 2, cases: 1 })
    // a case that was looked at again is no longer marked
    saveCase('2-1-28/2', 'economic', [P('plaintiff', 'NOBODY MCHJ', { tin: '222222222', tinSrc: 'orginfo', conf: 'exact' })], 'done')
    expect((await listCases('recheck')).map((c) => c.caseNumber)).toEqual(['2-1-28/3'])
  })
})
