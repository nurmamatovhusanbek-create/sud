import 'server-only'
import crypto from 'node:crypto'
import { getDb } from './db'

/**
 * The captcha MEMORY: every picture the site accepted an answer for, kept in the one SQLite file with the answer and the expression it showed.
 *
 *  - A picture is known by the SHA-256 of its bytes. Asked again (the site re-serving a picture, a retry of the same challenge) it is answered from here with no
 *    model call. Measured Nov 2026 on recaptcha.sud.uz: 48 pictures in a row were 48 different files (random font, colours, noise), so an exact repeat is the rare
 *    case; the memory's main worth is the labelled collection (picture + expression + verified answer) a local reader can be fine-tuned from.
 *  - Only an answer the SITE ACCEPTED is kept (`remember` is called after the token came back), so a misreading never enters. A remembered answer the site REFUSES is
 *    forgotten at once (`forget`).
 *  - The counters (model calls, memory hits, refusals) live in `meta` so Settings can show what the memory saved.
 */

/** the collection's size: the owner's log showed ≈ 3,500 pictures solved already, so 4,000 was about to start deleting the oldest */
export const MAX_PICTURES = 30_000

export interface Known {
  answer: number
  expr: string | null
}

/** the key of a picture: the hash of its bytes */
export const pictureKey = (imageBase64: string): string => crypto.createHash('sha256').update(Buffer.from(imageBase64, 'base64')).digest('hex')

export function recall(key: string): Known | null {
  try {
    const r = getDb().prepare('SELECT answer, expr FROM captcha_solved WHERE sha = ?').get(key) as { answer: number; expr: string | null } | undefined
    return r ? { answer: Number(r.answer), expr: r.expr ? String(r.expr) : null } : null
  } catch {
    return null // a memory that cannot be read is a memory that does not know
  }
}

export function remember(key: string, site: string, imageBase64: string, answer: number, expr: string | null, now = Date.now()): void {
  try {
    const db = getDb()
    db.prepare('INSERT OR IGNORE INTO captcha_solved (sha, site, answer, expr, png, solved_at, hits, last_hit_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)').run(key, site, answer, expr, Buffer.from(imageBase64, 'base64'), now)
    // a bounded collection: the pictures least recently useful go first
    const n = Number((db.prepare('SELECT COUNT(*) AS n FROM captcha_solved').get() as { n: number }).n)
    if (n > MAX_PICTURES) db.prepare('DELETE FROM captcha_solved WHERE sha IN (SELECT sha FROM captcha_solved ORDER BY MAX(solved_at, last_hit_at) ASC LIMIT ?)').run(n - MAX_PICTURES)
  } catch {
    /* the memory is a convenience: a failed write never fails a captcha */
  }
}

export function forget(key: string): void {
  try {
    getDb().prepare('DELETE FROM captcha_solved WHERE sha = ?').run(key)
  } catch {
    /* nothing to forget */
  }
}

export function noteHit(key: string, now = Date.now()): void {
  try {
    getDb().prepare('UPDATE captcha_solved SET hits = hits + 1, last_hit_at = ? WHERE sha = ?').run(now, key)
  } catch {
    /* ignore */
  }
}

// ---- the counters -------------------------------------------------------------------------------------------------------------------

export type Counter = 'model_calls' | 'memory_hits' | 'refused_remembered' | 'refused_model' | 'accepted_model' | 'local_used' | 'refused_local' | 'accepted_local' | 'reader_missed'
const META = 'captcha_counters'

function readCounters(): Record<Counter, number> {
  try {
    const r = getDb().prepare('SELECT v FROM meta WHERE k = ?').get(META) as { v: string } | undefined
    const j = r ? (JSON.parse(String(r.v)) as Partial<Record<Counter, number>>) : {}
    return { model_calls: j.model_calls ?? 0, memory_hits: j.memory_hits ?? 0, refused_remembered: j.refused_remembered ?? 0, refused_model: j.refused_model ?? 0, accepted_model: j.accepted_model ?? 0, local_used: j.local_used ?? 0, refused_local: j.refused_local ?? 0, accepted_local: j.accepted_local ?? 0, reader_missed: j.reader_missed ?? 0 }
  } catch {
    return { model_calls: 0, memory_hits: 0, refused_remembered: 0, refused_model: 0, accepted_model: 0, local_used: 0, refused_local: 0, accepted_local: 0, reader_missed: 0 }
  }
}

export function count(c: Counter, by = 1): void {
  try {
    const cur = readCounters()
    cur[c] += by
    getDb().prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(META, JSON.stringify(cur))
  } catch {
    /* ignore */
  }
}

export interface CaptchaStats extends Record<Counter, number> {
  /** pictures kept (each with its verified answer and expression) */
  stored: number
  /** of those, with an expression (usable as labelled examples) */
  labelled: number
  /** pictures answered WITHOUT a model call (memory or local reader), in percent of all pictures asked (0 when none yet) */
  hitPercent: number
  /** the size of the stored pictures, bytes */
  bytes: number
}

export function captchaStats(): CaptchaStats {
  const c = readCounters()
  let stored = 0
  let labelled = 0
  let bytes = 0
  try {
    const r = getDb().prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN expr IS NOT NULL AND expr != '' THEN 1 ELSE 0 END) AS l, SUM(LENGTH(png)) AS b FROM captcha_solved").get() as { n: number; l: number | null; b: number | null }
    stored = Number(r.n)
    labelled = Number(r.l ?? 0)
    bytes = Number(r.b ?? 0)
  } catch {
    /* an unreadable database shows zeros */
  }
  const asked = c.model_calls + c.memory_hits + c.local_used
  return { ...c, stored, labelled, bytes, hitPercent: asked ? Math.round(((c.memory_hits + c.local_used) / asked) * 100) : 0 }
}

// ---- how often the site hands out a token WITHOUT a picture, per route --------------------------------------------------------------

const META_ROUTES = 'captcha_routes'
export interface RouteRate {
  /** analyze calls that returned a token at once (no picture to read) */
  direct: number
  /** analyze calls that demanded a picture */
  challenge: number
}

/** a route key for the counters: the worker's host, or `default` when the call was not pinned to one */
export const routeKey = (worker?: string): string => {
  if (!worker) return 'default'
  try {
    return new URL(worker).host
  } catch {
    return String(worker).slice(0, 40)
  }
}

function readRoutes(): Record<string, RouteRate> {
  try {
    const r = getDb().prepare('SELECT v FROM meta WHERE k = ?').get(META_ROUTES) as { v: string } | undefined
    return r ? (JSON.parse(String(r.v)) as Record<string, RouteRate>) : {}
  } catch {
    return {}
  }
}

/** one analyze answer: a token at once (`direct`) or a picture to read (`challenge`), per route. The picture is the expensive case: this is how the app learns which route avoids it. */
export function countAnalyze(route: string, direct: boolean): void {
  try {
    const all = readRoutes()
    const cur = all[route] ?? { direct: 0, challenge: 0 }
    if (direct) cur.direct++
    else cur.challenge++
    all[route] = cur
    getDb().prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(META_ROUTES, JSON.stringify(all))
  } catch {
    /* ignore */
  }
}

export interface RouteStat extends RouteRate {
  route: string
  /** share of analyze calls that gave a token at once, percent */
  directPercent: number
}

export function routeStats(): RouteStat[] {
  return Object.entries(readRoutes())
    .map(([route, r]) => ({ route, ...r, directPercent: r.direct + r.challenge ? Math.round((r.direct / (r.direct + r.challenge)) * 100) : 0 }))
    .sort((a, b) => b.direct + b.challenge - (a.direct + a.challenge))
}
