import { afterAll, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

mock.module('server-only', () => ({}))
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filter-cache-'))
process.env.PUBLIC_ORDERS_DIR = DIR
process.env.PUBLIC_ORDERS_BACKUP_DIR = 'off'
afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }))
const { cachedCatalog, keepCatalog } = await import('../filter-cache')

const cat = { courts: [{ id: 'a', name: 'A' }], categories: [], documentTypes: [], judges: [], errors: {} }

describe('the filter dictionaries are kept for a week', () => {
  test('kept on disk, served again, expired after a week', async () => {
    expect(await cachedCatalog('ECONOMIC|')).toBeNull()
    await keepCatalog('ECONOMIC|', cat, 1_000)
    expect(await cachedCatalog('ECONOMIC|', 2_000)).toEqual(cat)
    expect(await cachedCatalog('ECONOMIC|', 1_000 + 8 * 24 * 3_600_000)).toBeNull()
  })
  test('a catalog with a part that could not be read is never kept', async () => {
    await keepCatalog('CIVIL|', { ...cat, errors: { categories: 'HTTP 500' } }, 1_000)
    expect(await cachedCatalog('CIVIL|', 2_000)).toBeNull()
  })
})
