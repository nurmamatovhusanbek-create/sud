import 'server-only'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FilterCatalog } from '@/core/public-orders'
import { dataDir } from './data-dir'

/**
 * The site's filter dictionaries, kept on disk for a week (`filter-catalog.json` in the orders folder): they hardly ever change, and reading them costs one request
 * every 10 s (the pace in front of the court-orders API), so a restart must not make the form wait again. A catalog with a part that could not be read is never kept.
 */
const WEEK = 7 * 24 * 3_600_000
const file = (): string => path.join(dataDir(), 'filter-catalog.json')

type Store = Record<string, { at: number; catalog: FilterCatalog }>

async function read(): Promise<Store> {
  try {
    const j = JSON.parse(await fs.readFile(file(), 'utf8')) as Store
    return j && typeof j === 'object' ? j : {}
  } catch {
    return {}
  }
}

export async function cachedCatalog(key: string, now = Date.now()): Promise<FilterCatalog | null> {
  const hit = (await read())[key]
  return hit && now - hit.at < WEEK ? hit.catalog : null
}

export async function keepCatalog(key: string, catalog: FilterCatalog, now = Date.now()): Promise<void> {
  if (Object.keys(catalog.errors).length) return
  const all = await read()
  all[key] = { at: now, catalog }
  try {
    await fs.mkdir(dataDir(), { recursive: true, mode: 0o700 })
    await fs.writeFile(file(), JSON.stringify(all), { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* a cache that cannot be written is just a cache */
  }
}
