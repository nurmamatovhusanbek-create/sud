import 'server-only'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { NATIVE_PINS } from './pins'

/**
 * Loads one of the Rust modules (`native/`, compiled to WebAssembly and COMMITTED as `native/dist/<name>.wasm`).
 *  - The file's SHA-256 must equal the pin in `pins.ts`: a swapped or damaged file is refused, never run. Nothing is downloaded at run time.
 *  - A module that cannot load (missing file, wrong hash, a runtime without WebAssembly) is simply NOT USED: every caller has the plain TypeScript way as its fallback,
 *    and the app starts and works without any module (`SUD_NATIVE=0` switches them all off, to compare or to rule one out).
 */

export type NativeName = 'pow' | 'orders'

const loaded = new Map<NativeName, { instance: WebAssembly.Instance | null; failure: string | null }>()

export function nativeDisabled(): boolean {
  return process.env.SUD_NATIVE === '0'
}

export function nativeFile(name: NativeName): string {
  return path.join(process.cwd(), 'native', 'dist', `${name}.wasm`)
}

export function loadNative(name: NativeName): WebAssembly.Instance | null {
  if (nativeDisabled()) return null
  const hit = loaded.get(name)
  if (hit) return hit.instance
  let instance: WebAssembly.Instance | null = null
  let failure: string | null = null
  try {
    const bytes = fs.readFileSync(nativeFile(name))
    const sha = crypto.createHash('sha256').update(bytes).digest('hex')
    if (sha !== NATIVE_PINS[name]) failure = `${name}.wasm: SHA-256 mos kelmadi`
    else instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {})
  } catch (e) {
    failure = `${name}.wasm: ${e instanceof Error ? e.message.slice(0, 160) : String(e).slice(0, 160)}`
  }
  if (failure) console.error(`[native] ${failure}: the plain way is used`)
  loaded.set(name, { instance, failure })
  return instance
}

export function nativeFailure(name: NativeName): string | null {
  return loaded.get(name)?.failure ?? null
}

/** Test hook: load again (a different `SUD_NATIVE`, a replaced file). */
export function resetNativeForTests(): void {
  loaded.clear()
}
