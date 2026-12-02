import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { distinctiveName } from '@/core/classify'
import type { FullCaseData } from '@/lib/court-case-types'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'party-free-'))
process.env.SUD_DB = path.join(DIR, 'sud.db')
process.env.CASE_STORE_DIR = DIR
process.env.PUBLIC_ORDERS_DIR = path.join(DIR, 'orders')
const dbm = await import('../../db')
const { writeDetail } = await import('../../case-store')
const { caseState, writeName } = await import('../party-store')
const { settleFree, planCases } = await import('../party-job-real')
const { readPartySettings, writePartySettings } = await import('../party-settings')
afterAll(() => {
  dbm.closeDb()
  fs.rmSync(DIR, { recursive: true, force: true })
})

const page = (g: Record<string, string>): FullCaseData => ({ general: { plaintiff: '', plaintiffTin: '', defendant: '', defendantTin: '', thirdParty: '', ...g } as never, firstInstance: null, appellate: null, cassation: null, inspection: null })
const ref = (n: number) => ({ caseNumber: `4-1001-2600/${n}`, court: 'economic' as const })

describe('a case settled from what the app already holds', () => {
  test('the court gave both STIRs, or one side is a person: written at once, no request', () => {
    writeDetail('economic', ref(1).caseNumber, page({ plaintiff: 'ULTRA MAX MCHJ', plaintiffTin: '300000001', defendant: 'ANOR BANK AJ', defendantTin: '207275139' }))
    expect(settleFree(ref(1).caseNumber, 'economic')).toBe(true)
    expect(caseState(ref(1).caseNumber)?.state).toBe('done')
    writeDetail('economic', ref(2).caseNumber, page({ plaintiff: 'ULTRA MAX MCHJ', plaintiffTin: '300000001', defendant: 'Karimov Anvar Bakhtiyorovich' }))
    expect(settleFree(ref(2).caseNumber, 'economic')).toBe(true)
  })
  test('a company with no STIR that was never searched is left for the job; no page stored is left too', () => {
    writeDetail('economic', ref(3).caseNumber, page({ plaintiff: 'ULTRA MAX MCHJ', plaintiffTin: '300000001', defendant: 'NOMA’LUM TEXNIKA MCHJ' }))
    expect(settleFree(ref(3).caseNumber, 'economic')).toBe(false)
    expect(caseState(ref(3).caseNumber)).toBeNull()
    expect(settleFree(ref(99).caseNumber, 'economic')).toBe(false)
  })
  test('once that name was searched (found for good), the case is settled for free', () => {
    const fold = distinctiveName('NOMA’LUM TEXNIKA MCHJ') // the key the job uses
    writeName(fold, { name: 'NOMA’LUM TEXNIKA MCHJ', tin: '400000004', conf: 'exact', orgName: 'NOMA’LUM TEXNIKA MCHJ', candidates: '', at: Date.now() })
    writeDetail('economic', ref(4).caseNumber, page({ plaintiff: 'ULTRA MAX MCHJ', plaintiffTin: '300000001', defendant: 'NOMA’LUM TEXNIKA MCHJ' }))
    expect(settleFree(ref(4).caseNumber, 'economic')).toBe(true)
    expect(caseState(ref(4).caseNumber)?.state).toBe('done')
  })
})

describe('the plan over the real database', () => {
  test('puts free cases before those that need orginfo before those whose page is missing, and leaves done cases out', async () => {
    writeDetail('economic', ref(10).caseNumber, page({ plaintiff: 'ALFA SAVDO MCHJ', defendant: 'BETA QURILISH MCHJ' })) // needs orginfo
    writeDetail('economic', ref(11).caseNumber, page({ plaintiff: 'ULTRA MAX MCHJ', plaintiffTin: '300000001', defendant: 'ANOR BANK AJ', defendantTin: '207275139' })) // free
    const { refs, plan } = await planCases([ref(12), ref(10), ref(11), ref(1)], (c) => c !== ref(1).caseNumber) // 12: no page; 1 is done
    expect(refs.map((r) => r.caseNumber)).toEqual([ref(11).caseNumber, ref(10).caseNumber, ref(12).caseNumber])
    expect(plan).toMatchObject({ cases: 3, free: 1, stored: 1, fetch: 1, names: 2 })
    expect(plan.seconds).toBeGreaterThan(0)
  })
})

describe('the switch', () => {
  test('is off until ticked, is remembered, and a damaged file is off', () => {
    expect(readPartySettings()).toEqual({ afterDownload: false, lanes: 3 })
    writePartySettings({ afterDownload: true, lanes: 5 })
    expect(readPartySettings()).toEqual({ afterDownload: true, lanes: 5 })
    writePartySettings({ afterDownload: true, lanes: 99 }) // out of range: clamped
    expect(readPartySettings().lanes).toBe(6)
    fs.writeFileSync(path.join(DIR, 'orders', 'parties-settings.json'), '{not json')
    expect(readPartySettings()).toEqual({ afterDownload: false, lanes: 3 })
  })
})
