import 'server-only'
import { getDb } from './db'

/**
 * «Telegram orqali kuzatilayotgan»: the companies a person asked the BOT to watch and the bot's ADMIN approved. The list is only a list: approving starts nothing (no court list, no
 * bills, no Kuzatuv): the person opens the company in the app and starts the workflows exactly as for any other company. One `meta` row per company; taking a company off the list
 * (from the bot, or the ✕ on its card) removes the row and nothing else: whatever the app scraped for it stays. The app tells the bot the list in every pull (`lib/bot-link`).
 */

export interface TelegramWatch {
  tin: string
  name: string
  /** who asked, as the bot knows them: Telegram id and a short name */
  by: Array<{ id: number; name: string }>
  at: number
}

const PREFIX = 'tg_watch:'
const TIN = /^\d{9}$/
const MAX = 2000

function parse(v: unknown, tin: string): TelegramWatch | null {
  try {
    const o = JSON.parse(String(v)) as Partial<TelegramWatch>
    if (!o || typeof o !== 'object') return null
    const by = Array.isArray(o.by) ? o.by.filter((b) => b && Number.isSafeInteger(b.id) && b.id > 0).map((b) => ({ id: b.id, name: String(b.name ?? '').slice(0, 40) })).slice(0, 50) : []
    return { tin, name: String(o.name ?? '').slice(0, 200), by, at: Number(o.at) || 0 }
  } catch {
    return null
  }
}

export function listTelegramWatch(): TelegramWatch[] {
  try {
    const rows = getDb().prepare("SELECT k, v FROM meta WHERE k LIKE 'tg_watch:%'").all()
    return rows.map((r) => parse(r.v, String(r.k).slice(PREFIX.length))).filter((e): e is TelegramWatch => !!e && TIN.test(e.tin)).sort((a, b) => b.at - a.at || a.tin.localeCompare(b.tin))
  } catch {
    return []
  }
}

/** put a company on the list (or add people who asked to it); the name is kept when the company has one already */
export function addTelegramWatch(e: { tin: string; name?: string; by?: Array<{ id: number; name: string }> }, now: number = Date.now()): TelegramWatch | null {
  if (!TIN.test(e.tin)) return null
  const list = listTelegramWatch()
  const old = list.find((x) => x.tin === e.tin)
  if (!old && list.length >= MAX) return null
  const by = [...(old?.by ?? [])]
  for (const b of e.by ?? []) if (!by.some((x) => x.id === b.id)) by.push({ id: b.id, name: b.name })
  const next: TelegramWatch = { tin: e.tin, name: old?.name || (e.name ?? ''), by: by.slice(0, 50), at: old?.at || now }
  getDb().prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(PREFIX + e.tin, JSON.stringify({ name: next.name, by: next.by, at: next.at }))
  return next
}

export function removeTelegramWatch(tin: string): boolean {
  if (!TIN.test(tin)) return false
  return getDb().prepare('DELETE FROM meta WHERE k = ?').run(PREFIX + tin).changes > 0
}

/** what the app tells the bot in every pull: each company and the ids of the people who asked for it */
export const telegramBrief = (): Array<{ tin: string; by: number[] }> => listTelegramWatch().map((e) => ({ tin: e.tin, by: e.by.map((b) => b.id) }))
