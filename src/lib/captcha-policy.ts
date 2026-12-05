import 'server-only'
import { getDb } from './db'
import { clampReaderTries, READER_FIRST_DEFAULT } from '@/core/captcha-notes'

/** The operator's choice for the captcha solver (Settings › Captcha), kept in `meta`: how many pictures the local reader may take before the model is asked (`core/captcha-notes`). */
const META = 'captcha_policy'

export function readerFirstTries(): number {
  try {
    const r = getDb().prepare('SELECT v FROM meta WHERE k = ?').get(META) as { v: string } | undefined
    const j = r ? (JSON.parse(String(r.v)) as { readerTries?: unknown }) : {}
    return j.readerTries === undefined ? READER_FIRST_DEFAULT : clampReaderTries(j.readerTries)
  } catch {
    return READER_FIRST_DEFAULT
  }
}

export function setReaderFirstTries(n: unknown): number {
  const v = clampReaderTries(n)
  getDb().prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(META, JSON.stringify({ readerTries: v }))
  return v
}
