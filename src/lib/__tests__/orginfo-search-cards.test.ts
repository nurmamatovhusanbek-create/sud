/**
 * orginfo.uz's search page, REAL cards (read live, Dec 2026: «Ipoteka bank»): the name, the STIR, the registration date, the address and the red «Tugatilgan» (liquidated)
 * badge are all in each card. The first version of the parser read an empty name from every one of them, so no party of an order could be matched to its company.
 */
import { describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

mock.module('server-only', () => ({}))
const { parseSearchResults } = await import('../orginfo')
const { matchOrginfo } = await import('@/core/order-parties')
const html = fs.readFileSync(path.join(import.meta.dir, 'fixtures', 'orginfo-search-cards.html'), 'utf8')

describe('the cards of a search page', () => {
  const r = parseSearchResults(html)
  test('every card gives its STIR, its name (never empty), and whether the company is still working', () => {
    expect(r.map((c) => [c.tin, c.active])).toEqual([['202858483', true], ['202858463', false], ['201027734', false]])
    expect(r.every((c) => c.name.length > 3 && c.name !== '—')).toBe(true)
    expect(r[0]!.name).toBe('"IPOTEKA-BANK" aksiyadorlik tijorat iрoteka banki')
    expect(r[1]!.name).toBe('Ипотека банк')
    expect(r[0]!.date).toBe('26.03.1999')
    expect(r[0]!.region).toContain('Toshkent shahri')
    expect(r[1]!.region).toBe('—') // «None» is no address
    expect(r[0]!.orgInfoUrl).toBe('https://orginfo.uz/uz/organization/3c44f0ddc688/')
  })
  test('a page with no card is an empty list, not an error', () => {
    expect(parseSearchResults('<html><body>Natija topilmadi</body></html>')).toEqual([])
  })
  test('with the real cards a court\'s Cyrillic «Ипотека банк» finds the ONE active registration, not the liquidated namesakes', () => {
    const hits = r.map((c) => ({ name: c.name, tin: c.tin, active: c.active }))
    // the liquidated «Ипотека банк» has exactly the court's name; the working bank is registered under a longer one: partial, and the only active one
    expect(matchOrginfo('«ИПОТЕКА БАНК» АЖ', hits)).toMatchObject({ kind: 'found', tin: '202858483' })
  })
})
