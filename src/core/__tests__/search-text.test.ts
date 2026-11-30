import { describe, expect, test } from 'bun:test'
import { matchesQuery, normalizeQuery } from '../search-text'

describe('searching names', () => {
  test('case and every kind of apostrophe are ignored', () => {
    expect(normalizeQuery("Toshkent O'rta")).toBe(normalizeQuery('toshkent oʻrta'))
    expect(normalizeQuery('Gʻazna')).toBe('gazna')
  })
  test('a name matches when it contains what was typed; nothing typed matches everything', () => {
    expect(matchesQuery('Toshkent shahar iqtisodiy sudi', "tosh sh")).toBe(false) // a phrase, not word starts
    expect(matchesQuery('Toshkent shahar iqtisodiy sudi', 'shahar iq')).toBe(true)
    expect(matchesQuery('Oʻzbekiston', "o'zbek")).toBe(true)
    expect(matchesQuery('Anything', '   ')).toBe(true)
  })
})
