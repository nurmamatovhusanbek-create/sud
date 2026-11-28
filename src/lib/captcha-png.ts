import zlib from 'node:zlib'
import type { Pixels } from '@/core/captcha-reader'

/**
 * The pictures of recaptcha.sud.uz are 8-bit PNGs (RGB, 280×80). This reads such a PNG (no interlacing; grey, RGB or RGBA) into RGB bytes with zlib alone, so
 * the local reader needs no image library. Anything else (16-bit, palette, interlaced, damaged) gives null: the picture then goes to the model as before.
 */
export function decodePng(bytes: Uint8Array): Pixels | null {
  try {
    const b = Buffer.from(bytes)
    if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47) return null
    let p = 8
    let w = 0
    let h = 0
    let depth = 0
    let ct = 0
    let interlace = 0
    const idat: Buffer[] = []
    while (p + 12 <= b.length) {
      const len = b.readUInt32BE(p)
      const type = b.toString('latin1', p + 4, p + 8)
      const data = b.subarray(p + 8, p + 8 + len)
      if (type === 'IHDR') {
        w = data.readUInt32BE(0)
        h = data.readUInt32BE(4)
        depth = data[8]
        ct = data[9]
        interlace = data[12]
      } else if (type === 'IDAT') idat.push(data)
      else if (type === 'IEND') break
      p += 12 + len
    }
    const ch = ct === 2 ? 3 : ct === 6 ? 4 : ct === 0 ? 1 : 0
    if (!w || !h || w > 2000 || h > 2000 || depth !== 8 || !ch || interlace !== 0) return null
    const raw = zlib.inflateSync(Buffer.concat(idat))
    const stride = w * ch
    if (raw.length < h * (stride + 1)) return null
    const px = Buffer.alloc(h * stride)
    let q = 0
    for (let y = 0; y < h; y++) {
      const f = raw[q++]
      for (let x = 0; x < stride; x++) {
        const v = raw[q++]
        const a = x >= ch ? px[y * stride + x - ch] : 0
        const up = y ? px[(y - 1) * stride + x] : 0
        const c = x >= ch && y ? px[(y - 1) * stride + x - ch] : 0
        let r: number
        if (f === 0) r = v
        else if (f === 1) r = v + a
        else if (f === 2) r = v + up
        else if (f === 3) r = v + ((a + up) >> 1)
        else if (f === 4) {
          const pp = a + up - c
          const pa = Math.abs(pp - a)
          const pb = Math.abs(pp - up)
          const pc = Math.abs(pp - c)
          r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)
        } else return null
        px[y * stride + x] = r & 255
      }
    }
    const rgb = new Uint8Array(w * h * 3)
    for (let i = 0; i < w * h; i++) {
      if (ch === 1) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = px[i]
      else {
        rgb[i * 3] = px[i * ch]
        rgb[i * 3 + 1] = px[i * ch + 1]
        rgb[i * 3 + 2] = px[i * ch + 2]
      }
    }
    return { w, h, rgb }
  } catch {
    return null
  }
}
