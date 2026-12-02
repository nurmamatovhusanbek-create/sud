import 'server-only'
import { getDb } from './db'

/**
 * What the BOT asked for that the BROWSER must apply: «Kuzatuvga olish» / «Kuzatuvdan olish» pressed in the bot flips the server's side (`lib/bot-link` › `watchCompany`), but the
 * app's company lists (home, Kuzatuv) are the browser's own registry in `localStorage`, which the server cannot write. So each request is also put here, and an open page takes
 * it (`POST /api/registry-inbox`, `shell/registry-inbox`) and applies it with `setWatched`. One `meta` row, at most one entry per company (the latest wins), 200 entries. Nothing
 * here starts any work: it only carries a flag to the page.
 */

export interface InboxEntry {
  tin: string
  on: boolean
  name: string
  at: number
}

const KEY = 'registry_inbox'
const MAX = 200

function read(): InboxEntry[] {
  try {
    const r = getDb().prepare('SELECT v FROM meta WHERE k = ?').get(KEY)
    const list = r ? (JSON.parse(String(r.v)) as unknown) : []
    return Array.isArray(list) ? (list as InboxEntry[]).filter((e) => e && /^\d{9}$/.test(String(e.tin)) && typeof e.on === 'boolean') : []
  } catch {
    return []
  }
}

const write = (list: InboxEntry[]): void => void getDb().prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(KEY, JSON.stringify(list))

export function pushInbox(e: { tin: string; on: boolean; name?: string }, now: number = Date.now()): void {
  const list = read().filter((x) => x.tin !== e.tin)
  list.push({ tin: e.tin, on: e.on, name: (e.name ?? '').slice(0, 200), at: now })
  write(list.slice(-MAX))
}

/** everything waiting, removed (a page that takes it applies it) */
export function takeInbox(): InboxEntry[] {
  const list = read()
  if (list.length) write([])
  return list
}

/** the name the published orders give a company (a sure STIR): the registered name when there is one, else the one the courts wrote most often; '' when none */
export function partyNameOf(tin: string): string {
  try {
    const r = getDb()
      .prepare("SELECT CASE WHEN org_name <> '' THEN org_name ELSE name END n, COUNT(*) c FROM order_parties WHERE tin = ? AND conf IN ('exact', 'given', 'known') GROUP BY n ORDER BY c DESC LIMIT 1")
      .get(tin)
    return r ? String(r.n) : ''
  } catch {
    return ''
  }
}
