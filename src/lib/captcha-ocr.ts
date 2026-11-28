import 'server-only'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { decodePng } from './captcha-png'
import { ocrDecode, ocrReading, preprocess, type OcrReading } from '@/core/captcha-ocr'

/**
 * The ONNX side of the local captcha reader: loads the bundled model once, runs a picture through it, hands the raw output to core/captcha-ocr.
 *
 *  - The model is a FILE IN THIS REPOSITORY (`models/captcha/`, ddddocr's `common_old.onnx`, MIT): nothing is ever downloaded at run time, and its SHA-256 is
 *    checked before it is loaded, so a swapped or damaged file is refused.
 *  - `onnxruntime-node` is a native module loaded lazily. If it cannot load (an unsupported machine, a missing file, a failed check) the reader is simply
 *    UNAVAILABLE: every picture then goes to the model exactly as before. Nothing here ever throws into the captcha flow.
 */

export const MODEL_FILE = 'ddddocr-common-old.onnx'
export const MODEL_SHA256 = 'b8f2ad9cbc1f2e3922a6cb9459e30824e7e2467f3fb4fd61420640e34ea0bf68'

interface Engine {
  run: (data: Float32Array, width: number, height: number) => Promise<{ logits: Float32Array; steps: number; classes: number }>
}

let engine: Promise<Engine | null> | null = null
let failure: string | null = null

function modelPath(): string {
  return path.join(process.cwd(), 'models', 'captcha', MODEL_FILE)
}

async function load(): Promise<Engine | null> {
  try {
    const file = modelPath()
    const bytes = fs.readFileSync(file)
    const sha = crypto.createHash('sha256').update(bytes).digest('hex')
    if (sha !== MODEL_SHA256) {
      failure = 'model fayli oʻzgargan (SHA-256 mos kelmadi)'
      return null
    }
    const ort = await import('onnxruntime-node')
    const session = await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['cpu'], graphOptimizationLevel: 'all', logSeverityLevel: 3 })
    const input = session.inputNames[0]
    return {
      run: async (data, width, height) => {
        const out = await session.run({ [input]: new ort.Tensor('float32', data, [1, 1, height, width]) })
        const t = out[session.outputNames[0]]
        const dims = t.dims as readonly number[] // [steps, 1, classes]
        return { logits: t.data as Float32Array, steps: Number(dims[0]), classes: Number(dims[dims.length - 1]) }
      },
    }
  } catch (e) {
    failure = e instanceof Error ? e.message.slice(0, 160) : String(e).slice(0, 160)
    return null
  }
}

/** the loaded reader, or null when it cannot run on this machine (the reason is in `ocrFailure`) */
export function ocrEngine(): Promise<Engine | null> {
  engine ??= load()
  return engine
}

export const ocrFailure = (): string | null => failure

export function resetOcrForTests(): void {
  engine = null
  failure = null
}

/** The reader's reading of a picture (PNG, base64), or null when it cannot read it or cannot run. Never throws. */
export async function ocrPredict(pngBase64: string): Promise<OcrReading | null> {
  try {
    const e = await ocrEngine()
    if (!e) return null
    const px = decodePng(Buffer.from(pngBase64, 'base64'))
    if (!px) return null
    const { data, width, height } = preprocess(px)
    const { logits, steps, classes } = await e.run(data, width, height)
    return ocrReading(ocrDecode(logits, steps, classes))
  } catch (err) {
    failure = err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)
    return null
  }
}
