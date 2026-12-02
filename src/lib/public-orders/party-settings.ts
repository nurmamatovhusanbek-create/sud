import 'server-only'
import fs from 'node:fs'
import path from 'node:path'
import { clampLanes, PARTY_LANES } from '@/core/order-parties'
import { dataDir } from './data-dir'

/**
 * The person's switch for «Tomonlar»: `afterDownload` = after an order is downloaded its case's parties are settled at once from what the app already holds (no
 * request), and when a download run ends the parties job goes on by itself with what still needs the sites. OFF until the person ticks it (nothing starts by itself).
 * Interface state in a small file next to the order store; losing it only switches it off.
 */
export interface PartySettings {
  afterDownload: boolean
  /** the orginfo lanes of the parties job (1 to 6): see `PARTY_LANES` */
  lanes: number
}

const file = () => path.join(dataDir(), 'parties-settings.json')

export function readPartySettings(): PartySettings {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8')) as { afterDownload?: unknown; lanes?: unknown }
    return { afterDownload: j.afterDownload === true, lanes: j.lanes === undefined ? PARTY_LANES.default : clampLanes(j.lanes) }
  } catch {
    return { afterDownload: false, lanes: PARTY_LANES.default }
  }
}

export function writePartySettings(s: PartySettings): void {
  try {
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file(), JSON.stringify({ afterDownload: s.afterDownload === true, lanes: clampLanes(s.lanes) }) + '\n', { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* the switch just is not remembered */
  }
}
