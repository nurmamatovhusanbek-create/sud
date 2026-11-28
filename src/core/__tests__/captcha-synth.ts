/** Synthetic captcha pictures for the reader's tests: the built-in block font, a random shift and size of the canvas, and dark one- and two-pixel noise lines and dots over it. */
import { renderText } from '../../lib/vlm-test-image'
import type { Pixels } from '../captcha-reader'

export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

/** `expr` like «7-3», «10+4» or «3×7» (× is drawn with the font's `*`) */
export function synthPicture(expr: string, seed: number, noise = true): Pixels {
  const r = rng(seed)
  const { width, height, pixels } = renderText(expr.replace('×', '*'))
  const padL = Math.floor(r() * 20)
  const padT = Math.floor(r() * 12)
  const w = width + padL + 30
  const h = height + padT + 10
  const g = new Uint8Array(w * h).fill(240)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) g[(y + padT) * w + x + padL] = pixels[y * width + x] > 150 ? 240 : 30
  if (noise) {
    for (let i = 0; i < 7; i++) {
      // a dark thin line (1 or 2 pixels thick) from a random point at a random slope
      const x0 = Math.floor(r() * w)
      const y0 = Math.floor(r() * h)
      const dx = r() * 2 - 1
      const dy = r() * 2 - 1
      const th = 1 + Math.floor(r() * 2)
      for (let t = 0; t < 200; t++) {
        const x = Math.round(x0 + dx * t)
        const y = Math.round(y0 + dy * t)
        for (let k = 0; k < th; k++) if (x >= 0 && y + k >= 0 && x < w && y + k < h) g[(y + k) * w + x] = 40
      }
    }
    for (let i = 0; i < 90; i++) g[Math.floor(r() * h) * w + Math.floor(r() * w)] = 20
  }
  const rgb = new Uint8Array(w * h * 3)
  for (let i = 0; i < w * h; i++) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = g[i]
  return { w, h, rgb }
}

/** a random expression the captcha could show: 1 to 10, + - × */
export function randomExpr(r: () => number): string {
  const n = () => 1 + Math.floor(r() * 10)
  const op = ['+', '-', '×'][Math.floor(r() * 3)]
  return `${n()}${op}${n()}`
}
