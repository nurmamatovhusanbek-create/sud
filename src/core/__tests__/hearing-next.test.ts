import { describe, expect, test } from 'bun:test'
import { hearingDone, pickUpcoming } from '../hearing-next'

const NOW = new Date(2026, 11, 2) // 02.12.2026
const h = (date: string, status = 'Тайинланган') => ({ date, status })

describe('the next hearing', () => {
  test('the earliest one that is not held and not in the past', () => {
    expect(pickUpcoming([h('13.02.2026'), h('05.12.2026'), h('09.12.2026')], NOW)?.date).toBe('05.12.2026')
  })
  test('today counts; a past one still marked scheduled does not', () => {
    expect(pickUpcoming([h('01.12.2026'), h('02.12.2026')], NOW)?.date).toBe('02.12.2026')
  })
  test('an entry with NO date (a «case opened» line) is never next: this showed as «Keyingi majlis - . -»', () => {
    expect(pickUpcoming([h('-', 'Иш қўзғатиш'), h('', 'Иш қўзғатиш'), h('20.11.2026', 'Якунланган')], NOW)).toBeUndefined()
    expect(pickUpcoming([h('-', 'Иш қўзғатиш'), h('09.12.2026')], NOW)?.date).toBe('09.12.2026')
  })
  test('a hearing that was held is not next, whatever its date', () => {
    expect(hearingDone('Ўтказилган')).toBe(true)
    expect(pickUpcoming([h('09.12.2026', 'Ўтказилган')], NOW)).toBeUndefined()
  })
})
