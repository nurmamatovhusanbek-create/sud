import 'server-only'
import zlib from 'node:zlib'
import { promisify } from 'node:util'
import { bucketAad, bucketId, open, sha256, type BucketRef } from './backup-crypto'
import { getFileBytes } from './telegram-client'

// compressing a bucket (up to tens of MB) on the event loop froze every download lane and every captcha for a second or more: the thread pool does it
export const gunzipAsync = promisify(zlib.gunzip) as (b: Buffer) => Promise<Buffer>

export type BucketRead = { ok: true; text: Buffer } | { ok: false; why: 'fetch' | 'hash' | 'open' | 'id'; error: string }

/**
 * Download, check, open and unpack ONE bucket of the channel. Every piece is checked against its hash and its authentication tag, the whole against its keyed id:
 * the same checks whether one bucket is read or several at once. Never throws.
 */
export async function readBucket(token: string, key: Buffer, b: BucketRef): Promise<BucketRead> {
  try {
    const gz: Buffer[] = []
    for (let i = 0; i < b.parts.length; i++) {
      const p = b.parts[i]!
      const f = await getFileBytes(token, p.fileId)
      if (!f.ok) return { ok: false, why: 'fetch', error: f.error }
      if (f.value.length !== p.size || sha256(f.value) !== p.sha256) return { ok: false, why: 'hash', error: 'hash mos kelmadi' }
      try {
        gz.push(open(key, f.value, bucketAad(b.id, i)))
      } catch {
        return { ok: false, why: 'open', error: 'ochib boʻlmadi' }
      }
    }
    const text = await gunzipAsync(Buffer.concat(gz))
    if (bucketId(key, text) !== b.id) return { ok: false, why: 'id', error: 'mazmun id ga mos kelmadi' }
    return { ok: true, text }
  } catch (e) {
    return { ok: false, why: 'fetch', error: e instanceof Error ? e.message : 'oʻqib boʻlmadi' }
  }
}

/**
 * How many buckets are read from Telegram at the same time (restore, load, the locator). Downloads are not messages: Telegram's send limits do not apply, and a
 * «too fast» answer is waited out by the client as before. 4 by default; `SUD_BACKUP_DOWNLOADS=1` reads one at a time.
 */
export function downloadsAhead(): number {
  const raw = process.env.SUD_BACKUP_DOWNLOADS
  if (raw === undefined || raw === '') return 4
  return Math.min(8, Math.max(1, Math.floor(Number(raw)) || 1))
}
