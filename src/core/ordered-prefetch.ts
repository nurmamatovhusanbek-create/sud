/**
 * Fetch many things at the same time but hand them over IN ORDER, one at a time.
 *
 * A restore reads hundreds of backup buckets from Telegram; each read is mostly waiting for the network, so up to `ahead` of them run together while the
 * caller applies the finished ones in the original order (a database write is never concurrent, and «bucket 7 failed» still means bucket 7). Nothing is
 * fetched beyond `ahead` items past the one being applied, so memory stays bounded (`ahead` buckets).
 *
 * `fetch` must not throw (return a value that says it failed); if it does, the item counts as failed with that error. `apply` returns false to STOP:
 * the items not yet applied are dropped (those already in flight finish and are discarded).
 */
export async function orderedPrefetch<I, R>(
  items: readonly I[],
  ahead: number,
  fetch: (item: I, index: number) => Promise<R>,
  apply: (result: R, item: I, index: number) => Promise<boolean> | boolean,
): Promise<number> {
  const width = Math.max(1, Math.floor(ahead) || 1)
  const pending = new Map<number, Promise<{ ok: true; value: R } | { ok: false; error: unknown }>>()
  const start = (i: number) => {
    if (i < items.length && !pending.has(i)) pending.set(i, fetch(items[i]!, i).then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error })))
  }
  for (let i = 0; i < Math.min(width, items.length); i++) start(i)
  let applied = 0
  for (let i = 0; i < items.length; i++) {
    const got = await pending.get(i)!
    pending.delete(i)
    start(i + width) // the slot that just freed
    if (!got.ok) throw got.error
    applied++
    if (!(await apply(got.value, items[i]!, i))) break
  }
  // whatever is still in flight has its error swallowed (nobody will read it)
  for (const p of pending.values()) void p
  return applied
}
