import 'server-only'
import fs from 'node:fs/promises'
import path from 'node:path'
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
    save: async (r) => {
      if (!r) {
        await fs.rm(resumeFile(), { force: true })
        return
      }
      await fs.mkdir(dataDir(), { recursive: true, mode: 0o700 })
      await fs.writeFile(resumeFile(), JSON.stringify(r), { encoding: 'utf8', mode: 0o600 })
    },
    load: async (): Promise<FilterResume | null> => {
      try {
        const r = JSON.parse(await fs.readFile(resumeFile(), 'utf8')) as FilterResume
        return r && r.filter && typeof r.next === 'number' ? r : null
      } catch {
        return null
      }
    },
  }))

export const filterSearchRunning = (): boolean => !!g.__sudFilterSearch?.isRunning()
