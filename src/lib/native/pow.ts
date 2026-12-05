import 'server-only'
import crypto from 'node:crypto'
import { loadNative } from './load'

/**
 * The captcha's proof-of-work in Rust (`native/pow`): the smallest nonce for which SHA-256(challenge + decimal(nonce)) starts with `difficulty` zero bits.
 * The JS loop it replaces (`solvePow` in lib/billing.ts) took ≈ 125 ms of a blocked event loop per picture at the site's difficulty 16; this takes ≈ 20 ms.
 * Returns null whenever the answer cannot be trusted or the module is not there: the caller then runs its own JS loop. The nonce is CHECKED here with `crypto` before it is returned.
 */

interface Exports {
  memory: WebAssembly.Memory
  pow_input: () => number
  pow_input_max: () => number
  pow_solve: (len: number, difficulty: number, maxTries: bigint) => bigint
}

export function leadingZeroBits(buf: Uint8Array): number {
  let count = 0
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) {
      count += 8
    } else {
      let byte = buf[i]
      while ((byte & 0x80) === 0) {
        count++
        byte <<= 1
      }
      break
    }
  }
  return count
}

export function solvePowNative(challenge: string, difficulty: number, maxTries = 60_000_000): number | null {
  const inst = loadNative('pow')
  if (!inst) return null
  try {
    const x = inst.exports as unknown as Exports
    const bytes = Buffer.from(challenge, 'utf8')
    if (bytes.length > x.pow_input_max() || !Number.isFinite(difficulty) || difficulty < 0) return null
    new Uint8Array(x.memory.buffer).set(bytes, x.pow_input())
    const n = Number(x.pow_solve(bytes.length, Math.min(256, Math.floor(difficulty)), BigInt(maxTries)))
    if (n < 0) return null
    // the module is trusted to be quick, not to be right: the answer is checked the way the site will check it
    const hash = crypto.createHash('sha256').update(challenge + n.toString()).digest()
    return leadingZeroBits(hash) >= difficulty ? n : null
  } catch {
    return null
  }
}
