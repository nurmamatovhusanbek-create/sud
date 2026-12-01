/**
 * The Mini App's outcome rules (bot/static/js/core/outcome.js) against the SAME table of spellings the bot's Rust code is tested with (bot/tests/fixtures/outcomes.json):
 * every spelling of one result («REFUSED», «рад этилди», «Daʼvo rad etildi» …) is one outcome, with one word and one colour.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const path = '../../../bot/static/js/core/outcome.js'
const { outcomeOf, OUTCOMES } = (await import(path)) as { outcomeOf: (t: unknown) => { key: string; word: string; tone: string } | null; OUTCOMES: Record<string, { key: string; word: string; tone: string }> }
const table = JSON.parse(readFileSync(new URL('../../../bot/tests/fixtures/outcomes.json', import.meta.url), 'utf8')) as Record<string, string[]>

describe('every spelling of a result is one outcome', () => {
  for (const [key, spellings] of Object.entries(table)) {
    test(`${key}: ${spellings.length} spellings`, () => {
      for (const s of spellings) expect(outcomeOf(s)?.key ?? 'none', `${JSON.stringify(s)} should be ${key}`).toBe(key)
    })
  }
  test('the word and the colour belong to the outcome', () => {
    expect(outcomeOf('Даъво рад этилди')).toEqual({ key: 'rejected', word: 'rad etildi', tone: 'bad' })
    expect(outcomeOf('REFUSED')).toBe(outcomeOf('рад этилди'))
    expect(Object.values(OUTCOMES).every((o) => ['done', 'hold', 'bad', 'live', 'void'].includes(o.tone))).toBe(true)
  })
  test('null and blank are nothing', () => {
    expect(outcomeOf(null)).toBeNull()
    expect(outcomeOf('  ')).toBeNull()
  })
})
