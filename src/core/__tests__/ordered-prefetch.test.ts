import { describe, expect, test } from 'bun:test'
import { orderedPrefetch } from '../ordered-prefetch'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('orderedPrefetch', () => {
  test('results are applied in order even when later items finish first, and never more than `ahead` run at once', async () => {
    let running = 0
    let peak = 0
    const order: number[] = []
    const n = await orderedPrefetch(
      [30, 5, 20, 1, 15, 2, 8],
      3,
      async (ms) => {
        running++
        peak = Math.max(peak, running)
        await sleep(ms)
        running--
        return ms
      },
      (r) => {
        order.push(r)
        return true
      },
    )
    expect(n).toBe(7)
    expect(order).toEqual([30, 5, 20, 1, 15, 2, 8])
    expect(peak).toBe(3)
  })

  test('the apply step is never run twice at the same time', async () => {
    let inside = 0
    let clash = false
    await orderedPrefetch([1, 2, 3, 4, 5], 4, async (x) => x, async () => {
      inside++
      if (inside > 1) clash = true
      await sleep(3)
      inside--
      return true
    })
    expect(clash).toBe(false)
  })

  test('apply returning false stops: later items are not applied and nothing new is started past the window', async () => {
    const started: number[] = []
    const applied: number[] = []
    const n = await orderedPrefetch(
      [0, 1, 2, 3, 4, 5, 6, 7],
      2,
      async (x) => {
        started.push(x)
        await sleep(2)
        return x
      },
      (x) => {
        applied.push(x)
        return x < 2
      },
    )
    expect(applied).toEqual([0, 1, 2])
    expect(n).toBe(3)
    expect(started.length).toBeLessThanOrEqual(5) // 3 applied + at most 2 in flight when it stopped
  })

  test('one at a time (ahead 1, or nonsense) is the old sequential loop', async () => {
    for (const ahead of [1, 0, -3, Number.NaN]) {
      let running = 0
      let peak = 0
      await orderedPrefetch([1, 2, 3], ahead, async () => {
        running++
        peak = Math.max(peak, running)
        await sleep(2)
        running--
      }, () => true)
      expect(peak).toBe(1)
    }
  })

  test('a fetch that throws surfaces at ITS turn, after the earlier ones were applied; the others do not leak an unhandled rejection', async () => {
    const applied: number[] = []
    await expect(
      orderedPrefetch([1, 2, 3, 4], 4, async (x) => {
        if (x === 2 || x === 4) throw new Error(`boom ${x}`)
        return x
      }, (x) => {
        applied.push(x)
        return true
      }),
    ).rejects.toThrow('boom 2')
    expect(applied).toEqual([1])
    await sleep(10)
  })

  test('an empty list is nothing to do', async () => {
    expect(await orderedPrefetch([], 4, async () => 1, () => true)).toBe(0)
  })
})
