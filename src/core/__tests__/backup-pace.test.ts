import { describe, expect, test } from 'bun:test'
import { GAP_MIN_MS, GAP_SAFE_MS, nextGap } from '../backup-pace'

describe('nextGap: the gap between two backup pieces is learned and remembered', () => {
  test('a flood answer sets the safe gap at once', () => {
    expect(nextGap(GAP_MIN_MS, 1, 40)).toBe(GAP_SAFE_MS)
    expect(nextGap(2000, 5, 3)).toBe(GAP_SAFE_MS)
  })
  test('calm backups ease it back by 15 % each, never below the quick gap', () => {
    let g = GAP_SAFE_MS
    const seen: number[] = []
    for (let i = 0; i < 12; i++) { g = nextGap(g, 0, 100); seen.push(g) }
    expect(seen[0]).toBe(2720)
    expect(seen.every((x, i) => i === 0 || x <= seen[i - 1]!)).toBe(true)
    expect(g).toBe(GAP_MIN_MS)
  })
  test('a small backup says nothing about the limit; nonsense input is held inside the range', () => {
    expect(nextGap(2500, 0, 5)).toBe(2500)
    expect(nextGap(Number.NaN, 0, 100)).toBe(Math.max(GAP_MIN_MS, Math.round(GAP_MIN_MS * 0.85)))
    expect(nextGap(99999, 0, 0)).toBe(GAP_SAFE_MS)
    expect(nextGap(-5, 0, 0)).toBe(GAP_MIN_MS)
  })
})
