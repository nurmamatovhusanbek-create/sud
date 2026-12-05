import 'server-only'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { registeredKey } from '@/core/bill-cases'
import type { StoredOrder } from '@/core/public-orders'
import { dataDir } from './public-orders/data-dir'
import { readPdf, listPdfs } from './public-orders/pdf-store'
import { readPurged } from './public-orders/purged-store'
import { allChecked, allOrders } from './public-orders/store'
import { indexWithFiles } from './public-orders/library-index'
import type { OrdersIndex } from './native/orders-index'
import { eachPartyCase, partiesFingerprint } from './public-orders/party-store'

/**
 * The downloaded court orders as backup buckets (the bot's «Qarorlar»). The orders are not in the database: the records are in
 * `~/.sud-tizimi/public-orders/shards`, the PDFs in `…/files`. EVERY found order has its record in a backup (the bot shows an order that is not downloaded
 * as «yuklanmagan»: saved at = 0), only a downloaded one has its PDF, and a PDF with no record (a file dropped in by hand) has no case to belong to and
 * stays here.
 *
 *   orders:<yy>      one line per order: [id, case number, instance, result, court, judge, category, pdf id, file name, size, court type, saved at (0 = not
 *                    downloaded)], then one line per CHECKED case with no order at all: ["k", case number, checked at (ms)] («tekshirilgan: qaror yoʻq»)
 *   parties:<yy>     one line per CASE whose parties the app found (`lib/public-orders/party-store`): [case number, court, looked at (ms), [[role, name, STIR, how sure, kind,
 *                    where the STIR came from, orginfo's name]]]; from the database, not the folder
 *   pdf:<pdf id>     the file itself
 *
 * They are rendered here, not in `db-buckets`, because they come from files (async), but they are named, merged and sealed like any bucket.
 */

export interface ExtraBucket {
  rows: number
  /** the bytes, or null when the source vanished since the listing */
  render: () => Promise<Buffer | null>
}

/** the case's registration year (two digits) from its number: 0 when the number does not say */
export function orderYear(caseNumber: string): number {
  const y = registeredKey(caseNumber)
  return y < 0 ? 0 : Math.floor(y / 100)
}

export const ordersBucketName = (year: number): string => `orders:${year}`
export const pdfBucketName = (pdfId: string): string => `pdf:${pdfId}`

/** a downloaded order's line in an `orders:<yy>` bucket */
export function orderLine(o: StoredOrder, savedAt: number): string {
  return JSON.stringify([o.id, o.caseNumber, o.instance, o.result, o.court, o.judge, o.category, o.pdfId.toLowerCase(), o.pdfName, o.pdfSize, o.courtType, Math.round(savedAt)])
}

/** a tombstone: an order the app removed because its file can never be downloaded ("x", file id, when): the merge drops the order from every copy, the bot forgets it */
export const purgeLine = (pdfId: string, atMs: number, caseNumber = '', restored = false): string => JSON.stringify(['x', pdfId.toLowerCase(), Math.round(atMs), caseNumber, restored ? 1 : 0])

/** a «checked, nothing published» line */
export const checkLine = (caseNumber: string, atMs: number): string => JSON.stringify(['k', caseNumber, Math.round(atMs)])

/** the parties of the cases, by the case's registration year (one line per case, in case-number order: the order `mergeBucketText` writes) */
function addPartyBuckets(out: Map<string, ExtraBucket>): void {
  const partyYears = new Map<number, string[]>()
  try {
    for (const c of eachPartyCase()) {
      const y = orderYear(c.caseNumber)
      const lines = partyYears.get(y) ?? partyYears.set(y, []).get(y)!
      lines.push(JSON.stringify([c.caseNumber, c.court, Math.round(c.at), c.parties]))
    }
  } catch {
    /* no database yet: no parties */
  }
  for (const y of [...partyYears.keys()].sort((a, b) => a - b)) {
    const text = Buffer.from(partyYears.get(y)!.join('\n') + '\n')
    out.set(`parties:${y}`, { rows: partyYears.get(y)!.length, render: async () => text })
  }
}

function addPdfBuckets(out: Map<string, ExtraBucket>, pids: Iterable<string>): void {
  for (const pid of pids) {
    out.set(pdfBucketName(pid), { rows: 1, render: async () => { const b = await readPdf(pid); return b ? Buffer.from(b) : null } })
  }
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * Every bucket the orders folder gives, by name, in a fixed order (records by year, then the PDFs by id).
 * With the Rust index (native/orders) the lines of the orders are rendered THERE, one year at a time, when the bucket is asked for: the app never holds the archive as objects.
 * The text is byte for byte the same as the plain way's (`orderBucketsPlain`, kept as the fallback and the specification; a bucket's hash decides whether it is uploaded again).
 */
export async function orderBuckets(): Promise<Map<string, ExtraBucket>> {
  const ix = await indexWithFiles().catch(() => null)
  if (ix) {
    try {
      return await orderBucketsNative(ix)
    } catch (e) {
      console.error(`[orders-buckets] the Rust index failed (${e instanceof Error ? e.message : String(e)}): the plain way is used`)
    }
  }
  return orderBucketsPlain()
}

async function orderBucketsNative(ix: OrdersIndex): Promise<Map<string, ExtraBucket>> {
  const out = new Map<string, ExtraBucket>()
  const years = new Map<number, { n: number; extra: Array<[string, string]> }>()
  const slot = (y: number) => years.get(y) ?? years.set(y, { n: 0, extra: [] }).get(y)!
  for (const [y, n] of ix.orderYears()) slot(y).n = n
  // a case that was checked and has no order, without a failed attempt: «tekshirilgan, qaror eʼlon qilinmagan»
  const checks = (await allChecked()).filter((c) => !c.seen.length && !c.error && Number.isFinite(Date.parse(c.at)))
  const withOrders = ix.casesWithOrders(checks.map((c) => c.caseNumber))
  for (const c of checks) if (!withOrders.has(c.caseNumber)) slot(orderYear(c.caseNumber)).extra.push([`k:${c.caseNumber}`, checkLine(c.caseNumber, Date.parse(c.at))])
  // the tombstones of removed orders, in the year of their case
  for (const p of (await readPurged()).values()) if (p.caseNumber) slot(orderYear(p.caseNumber)).extra.push([`x:${p.pdfId}`, purgeLine(p.pdfId, p.at, p.caseNumber, !!p.restored)])
  let plain: Promise<Map<string, ExtraBucket>> | null = null
  const generation = ix.generation
  for (const y of [...years.keys()].sort((a, b) => a - b)) {
    const s = years.get(y)!
    const name = ordersBucketName(y)
    let text: Buffer | null = null
    out.set(name, {
      rows: s.n + s.extra.length,
      render: async () => {
        if (text) return text
        try {
          if (ix.generation !== generation) throw new Error('the index was reset since the list was made') // (not a half-empty bucket)
          text = Buffer.from(ix.renderYear(y, s.extra))
        } catch (e) {
          // the module failed in the middle of a backup: this bucket is made the plain way (the rest of the run too: the index answers null from now on)
          console.error(`[orders-buckets] ${name}: the Rust index failed (${e instanceof Error ? e.message : String(e)}): the plain way is used`)
          plain ??= orderBucketsPlain()
          return (await (await plain).get(name)?.render()) ?? null
        }
        return text
      },
    })
  }
  addPartyBuckets(out)
  addPdfBuckets(out, ix.linkedPdfs())
  return out
}

export async function orderBucketsPlain(): Promise<Map<string, ExtraBucket>> {
  const out = new Map<string, ExtraBucket>()
  const pdfs = await listPdfs()
  const orders = await allOrders()
  const byYear = new Map<number, { orders: Array<{ id: string; line: string }>; checks: Array<{ n: string; line: string }>; gone: Array<{ p: string; line: string }> }>()
  const slot = (y: number) => byYear.get(y) ?? byYear.set(y, { orders: [], checks: [], gone: [] }).get(y)!
  const linked = new Set<string>()
  const withOrders = new Set<string>()
  for (const o of orders) {
    const pid = (o.pdfId ?? '').toLowerCase()
    if (!pid) continue // nothing to download later either
    const file = pdfs.get(pid)
    if (file) linked.add(pid)
    withOrders.add(o.caseNumber)
    slot(orderYear(o.caseNumber)).orders.push({ id: o.id, line: orderLine(o, file?.savedAt ?? 0) })
  }
  // a case that was checked and has no order, without a failed attempt: «tekshirilgan, qaror eʼlon qilinmagan»
  for (const c of await allChecked()) {
    if (c.seen.length || c.error || withOrders.has(c.caseNumber)) continue
    const at = Date.parse(c.at)
    if (Number.isFinite(at)) slot(orderYear(c.caseNumber)).checks.push({ n: c.caseNumber, line: checkLine(c.caseNumber, at) })
  }
  // the tombstones of removed orders, in the year of their case
  for (const p of (await readPurged()).values()) if (p.caseNumber) slot(orderYear(p.caseNumber)).gone.push({ p: p.pdfId, line: purgeLine(p.pdfId, p.at, p.caseNumber, !!p.restored) })
  for (const y of [...byYear.keys()].sort((a, b) => a - b)) {
    const s = byYear.get(y)!
    // one order of keys, the one `mergeBucketText` sorts by (an order's id, a check's «k:<case>»), so a merged copy and a rendered one are the same bytes
    const lines = [...s.orders.map((r) => ({ k: r.id, line: r.line })), ...s.checks.map((r) => ({ k: `k:${r.n}`, line: r.line })), ...s.gone.map((r) => ({ k: `x:${r.p}`, line: r.line }))].sort((a, b) => cmp(a.k, b.k)).map((r) => r.line)
    const text = Buffer.from(lines.join('\n') + '\n')
    out.set(ordersBucketName(y), { rows: lines.length, render: async () => text })
  }
  addPartyBuckets(out)
  addPdfBuckets(out, [...linked].sort())
  return out
}

/**
 * What the orders folder would add to a backup, as one short string (equal strings = nothing new): which PDFs are on disk and how big, and the shards'
 * sizes. Synchronous and cheap (names and sizes only: no file is read), so the automatic backup can ask every few minutes.
 */
export function ordersFingerprint(): string {
  const h = crypto.createHash('sha256')
  let dir: string
  try {
    dir = dataDir()
  } catch {
    return ''
  }
  const walk = (sub: string, ext: string): void => {
    let names: string[] = []
    try {
      names = fs.readdirSync(path.join(dir, sub)).filter((n) => n.endsWith(ext)).sort()
    } catch {
      return
    }
    for (const n of names) {
      try {
        h.update(`${sub}/${n}:${fs.statSync(path.join(dir, sub, n)).size}\n`)
      } catch {
        /* vanished while listing */
      }
    }
  }
  walk('files', '.pdf')
  walk('shards', '.jsonl')
  try {
    h.update(`purged:${fs.statSync(path.join(dir, 'purged.jsonl')).size}\n`)
  } catch {
    /* none removed */
  }
  h.update(`${partiesFingerprint()}\n`)
  try {
    h.update(`checked:${fs.statSync(path.join(dir, 'checked.jsonl')).size}\n`)
  } catch {
    /* no check records yet */
  }
  return h.digest('hex')
}
