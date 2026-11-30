import fs from 'node:fs/promises'
import path from 'node:path'
import { getDb } from './db'
import { customDir } from './documents/custom.server'
import { snapshotDir } from './snapshot-store'
import { caseStoreDir } from './case-store'
import { telegramFile } from './telegram-config'
import { vlmFile } from './vlm-config'
import { passFile } from './auto-backup'
import { lastBackup } from './backup'
import { listPdfs } from './public-orders/pdf-store'
import { readHidden } from './public-orders/hidden-store'
import { activePurged } from './public-orders/purged-store'
import { cacheStats } from './public-orders/store'

/**
 * Settings › Baza › «Kompyuterdagi maʼlumotlar»: EVERYTHING the app keeps on this computer, not only `sud.db`. The orders archive (records and PDFs) lives in
 * files next to the database, not in it, so a card that counted only the database looked nearly empty beside 1 600 orders. Read-only: counts and sizes, no site is asked.
 */

export interface DataMap {
  sqlite: { path: string; bytes: number; bills: number; cases: number; details: number; captchaPictures: number; captchaBytes: number }
  orders: {
    dir: string
    /** order records (one per published order) and the PDFs saved from them */
    records: number
    pdfs: number
    pdfBytes: number
    /** records cleared from the lists (kept) and removed entirely */
    hidden: number
    purged: number
    /** case numbers checked on public.sud.uz, and when the last check was */
    checkedCases: number
    lastCheckedAt: string | null
    /** the protected second copy of the records (not the PDFs) */
    mirror: { dir: string; lastAt: string | null } | null
  }
  files: {
    snapshots: { dir: string; n: number; bytes: number }
    caseFeeds: { dir: string; n: number; bytes: number }
    templates: { dir: string; n: number }
    keys: { vlm: boolean; telegram: boolean; backupPass: boolean }
  }
  /** the last backup to Telegram: when, how many channels took it, how much was sent */
  telegram: { created: string; channelsOk: number; channels: number; buckets: number; uploadedBytes: number } | null
}

const exists = async (f: string): Promise<boolean> => !!(await fs.stat(f).catch(() => null))

/** how many files a folder holds (optionally only those ending with `ext`) and their total size, recursively one level deep */
async function folder(dir: string, ext?: string): Promise<{ n: number; bytes: number }> {
  let n = 0
  let bytes = 0
  let names: string[] = []
  try {
    names = await fs.readdir(dir)
  } catch {
    return { n, bytes }
  }
  for (const name of names) {
    if (ext && !name.endsWith(ext)) continue
    const st = await fs.stat(path.join(dir, name)).catch(() => null)
    if (st?.isFile()) {
      n++
      bytes += st.size
    }
  }
  return { n, bytes }
}

export async function dataMap(): Promise<DataMap> {
  const db = getDb()
  const one = (sql: string): number => Number(db.prepare(sql).get()?.c ?? 0)
  let dbBytes = 0
  for (const suffix of ['', '-wal']) dbBytes += (await fs.stat(db.path + suffix).catch(() => null))?.size ?? 0
  const cap = db.prepare('SELECT COUNT(*) c, COALESCE(SUM(LENGTH(png)), 0) b FROM captcha_solved').get()
  const [stats, pdfs, hidden, purged] = await Promise.all([cacheStats(), listPdfs(), readHidden(), activePurged()])
  let pdfBytes = 0
  for (const v of pdfs.values()) pdfBytes += v.size
  const snaps = await folder(snapshotDir(), '.json')
  const feeds = await folder(caseStoreDir())
  const templates = await folder(customDir(), '.docx')
  const last = lastBackup()
  return {
    sqlite: {
      path: db.path,
      bytes: dbBytes,
      bills: one('SELECT COUNT(*) c FROM bills'),
      cases: one('SELECT COUNT(*) c FROM found_cases'),
      details: one('SELECT COUNT(*) c FROM case_details'),
      captchaPictures: Number(cap?.c ?? 0),
      captchaBytes: Number(cap?.b ?? 0),
    },
    orders: {
      dir: stats.dir,
      records: stats.orders,
      pdfs: pdfs.size,
      pdfBytes,
      hidden: hidden.size,
      purged: purged.size,
      checkedCases: stats.cases,
      lastCheckedAt: stats.lastCheckedAt,
      mirror: stats.backup ? { dir: stats.backup.dir, lastAt: stats.backup.lastAt } : null,
    },
    files: {
      snapshots: { dir: snapshotDir(), ...snaps },
      caseFeeds: { dir: caseStoreDir(), ...feeds },
      templates: { dir: customDir(), n: templates.n },
      keys: { vlm: await exists(vlmFile()), telegram: await exists(telegramFile()), backupPass: await exists(passFile()) },
    },
    telegram: last
      ? { created: last.created, channelsOk: last.channels ? last.channels.filter((c) => c.ok).length : 1, channels: last.channels?.length ?? 1, buckets: last.buckets ?? 0, uploadedBytes: last.uploadedBytes }
      : null,
  }
}
