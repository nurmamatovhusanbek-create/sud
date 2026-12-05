import 'server-only'
import fs from 'node:fs/promises'
import path from 'node:path'
import { filterKey } from '@/core/public-orders'
import { createFilterSearch, type FilterResume } from './filter-job'
import { dataDir } from './data-dir'
import { listFilteredPage } from './source'
import { allOrders, appendOrders } from './store'

type Job = ReturnType<typeof createFilterSearch>
const g = globalThis as unknown as { __sudFilterSearch?: Job }

const resumeFile = (): string => path.join(dataDir(), 'filter-resume.json')

/** The one filtered search of this server (on `globalThis`: a route bundle and the presence route must see the same one). Its place is kept in `filter-resume.json` next to the shards. */
export const filterSearch = (): Job =>
  (g.__sudFilterSearch ??= createFilterSearch({
    page: listFilteredPage,
    known: async () => new Set((await allOrders()).map((o) => o.id)),
    store: appendOrders,
    save: async (places) => {
      if (!places.length) {
        await fs.rm(resumeFile(), { force: true })
        return
      }
      await fs.mkdir(dataDir(), { recursive: true, mode: 0o700 })
      const tmp = `${resumeFile()}.${process.pid}.tmp`
      await fs.writeFile(tmp, JSON.stringify({ places }), { encoding: 'utf8', mode: 0o600 })
      await fs.rename(tmp, resumeFile()) // never a half-written file
    },
    load: async (): Promise<FilterResume[]> => {
      try {
        const j = JSON.parse(await fs.readFile(resumeFile(), 'utf8')) as unknown
        // the first version kept ONE place: `{filter, next, …}`
        const raw = Array.isArray((j as { places?: unknown }).places) ? (j as { places: unknown[] }).places : j && (j as { filter?: unknown }).filter ? [j] : []
        return raw.flatMap((r): FilterResume[] => {
          const p = r as Partial<FilterResume>
          if (!p || typeof p !== 'object' || !p.filter || typeof p.next !== 'number') return []
          return [{ key: p.key || filterKey(p.filter), filter: p.filter, next: p.next, rows: Number(p.rows) || 0, added: Number(p.added) || 0, total: p.total ?? null, pages: p.pages ?? null, startedAt: Number(p.startedAt) || 0, savedAt: Number(p.savedAt) || Date.now(), ...(p.complete ? { complete: true } : {}) }]
        })
      } catch {
        return []
      }
    },
  }))

export const filterSearchRunning = (): boolean => !!g.__sudFilterSearch?.isRunning()
