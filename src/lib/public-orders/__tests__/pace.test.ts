import { describe, expect, test } from 'bun:test'
import { ordersDictGapMs, ordersFileGapMs, ordersFileSlot, ordersGapMs } from '../pace'

describe('ordersGapMs (PUBLIC_ORDERS_MIN_GAP_MS)', () => {
  test('defaults to one request every 10 seconds', () => {
    expect(ordersGapMs({})).toBe(10_000)
    expect(ordersGapMs({ PUBLIC_ORDERS_MIN_GAP_MS: '' })).toBe(10_000)
  })
  test('can be changed, and 0 switches pacing off', () => {
    expect(ordersGapMs({ PUBLIC_ORDERS_MIN_GAP_MS: '3000' })).toBe(3_000)
    expect(ordersGapMs({ PUBLIC_ORDERS_MIN_GAP_MS: '0' })).toBe(0)
  })
  test('nonsense falls back to the default; absurd values are capped', () => {
    expect(ordersGapMs({ PUBLIC_ORDERS_MIN_GAP_MS: 'abc' })).toBe(10_000)
    expect(ordersGapMs({ PUBLIC_ORDERS_MIN_GAP_MS: '-5' })).toBe(0)
    expect(ordersGapMs({ PUBLIC_ORDERS_MIN_GAP_MS: '99999999' })).toBe(120_000)
  })
})

describe('ordersFileGapMs (PUBLIC_ORDERS_FILE_GAP_MS): the rest between two PDF downloads, counted from the end of the previous one', () => {
  test('defaults to 4 seconds; can be changed; 0 = no rest; nonsense falls back; capped', () => {
    expect(ordersFileGapMs({})).toBe(4_000)
    expect(ordersFileGapMs({ PUBLIC_ORDERS_FILE_GAP_MS: '2500' })).toBe(2_500)
    expect(ordersFileGapMs({ PUBLIC_ORDERS_FILE_GAP_MS: '0' })).toBe(0)
    expect(ordersFileGapMs({ PUBLIC_ORDERS_FILE_GAP_MS: 'abc' })).toBe(4_000)
    expect(ordersFileGapMs({ PUBLIC_ORDERS_FILE_GAP_MS: '99999999' })).toBe(120_000)
  })
})

describe('ordersDictGapMs (PUBLIC_ORDERS_DICT_GAP_MS): the dictionaries behind the filter form are not held to the searches’ 10 s', () => {
  test('one a second by default, changeable, 0 = off, nonsense = default', () => {
    expect(ordersDictGapMs({})).toBe(1_000)
    expect(ordersDictGapMs({ PUBLIC_ORDERS_DICT_GAP_MS: '2500' })).toBe(2_500)
    expect(ordersDictGapMs({ PUBLIC_ORDERS_DICT_GAP_MS: '0' })).toBe(0)
    expect(ordersDictGapMs({ PUBLIC_ORDERS_DICT_GAP_MS: 'x' })).toBe(1_000)
    expect(ordersDictGapMs({ PUBLIC_ORDERS_DICT_GAP_MS: '999999' })).toBe(60_000)
  })
})

describe('the file slot is PER ROUTE', () => {
  test('two routes may download at once; one route never carries two', async () => {
    const a1 = await ordersFileSlot('https://w1.example')
    const b1 = await ordersFileSlot('https://w2.example') // another route: not held back by the first
    let second = false
    const a2 = ordersFileSlot('https://w1.example').then((release) => {
      second = true
      return release
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(second).toBe(false) // the same route waits for the first to be done (and its rest)
    a1()
    b1()
    const release = await a2
    expect(second).toBe(true)
    release()
  })
})
