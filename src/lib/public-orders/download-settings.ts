import 'server-only'
import fs from 'node:fs'
import path from 'node:path'
import { clampDownloadLanes, DOWNLOAD_LANES } from '@/core/public-orders'
import { dataDir } from './data-dir'

/** The person's setting for the order downloads: how many go at once (1 to 10; 1 = one at a time). A small file next to the order store; losing it only brings back «one at a time». */
const file = () => path.join(dataDir(), 'download-settings.json')

export function readDownloadLanes(): number {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8')) as { lanes?: unknown }
    return j.lanes === undefined ? DOWNLOAD_LANES.default : clampDownloadLanes(j.lanes)
  } catch {
    return DOWNLOAD_LANES.default
  }
}

export function writeDownloadLanes(lanes: number): void {
  try {
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file(), JSON.stringify({ lanes: clampDownloadLanes(lanes) }) + '\n', { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* the setting just is not remembered */
  }
}
