/** The Mini App's short figure for a tile (bot/static/js/core/format.js `compact`): full up to 99 999, then thousands, then millions with a decimal comma. */
import { describe, expect, test } from 'bun:test'

const path = '../../../bot/static/js/core/format.js'
const { compact } = (await import(path)) as { compact: (n: unknown) => [string, string] }

describe('compact', () => {
  test('small figures are written in full, with the app’s thin groups', () => {
    expect(compact(0)).toEqual(['0', ''])
    expect(compact(1520)[1]).toBe('')
    expect(compact(1520)[0].replace(/\s/g, ' ')).toBe('1 520')
    expect(compact(99_999)[1]).toBe('')
  })
  test('from 100 000 it is thousands, from a million it is millions with one decimal comma', () => {
    expect(compact(100_000)).toEqual(['100', 'ming'])
    expect(compact(230_400)).toEqual(['230', 'ming'])
    expect(compact(1_000_000)).toEqual(['1', 'mln'])
    expect(compact(1_234_555)).toEqual(['1,2', 'mln'])
    expect(compact(12_450_000)).toEqual(['12,5', 'mln'])
  })
  test('junk is zero', () => {
    expect(compact(undefined)).toEqual(['0', ''])
    expect(compact('x')).toEqual(['0', ''])
  })
})
