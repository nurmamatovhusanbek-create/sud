/** The «new version» bar (bot/static/js/ui/update.js): the page remembers the build it started with and, when /health says another one, shows a bar once. */
import { afterAll, describe, expect, test } from 'bun:test'

class El {
  children: unknown[] = []
  className = ''
  listeners: Record<string, () => void> = {}
  constructor(public tag: string) {}
  addEventListener(ev: string, fn: () => void) { this.listeners[ev] = fn }
  append(...k: unknown[]) { this.children.push(...k) }
  setAttribute() {}
}
const G = globalThis as Record<string, unknown>
const saved = { document: G.document, fetch: G.fetch, location: G.location, Node: G.Node } // the fakes below are put back after this file: other tests share the process
afterAll(() => Object.assign(G, saved))
const bodyKids: El[] = []
const docListeners: Record<string, () => void> = {}
let hiddenNow = false
let build = 'aaaa'
;(globalThis as Record<string, unknown>).document = {
  createElement: (t: string) => new El(t),
  createTextNode: (t: string) => ({ text: t }),
  addEventListener: (ev: string, fn: () => void) => { docListeners[ev] = fn },
  get hidden() { return hiddenNow },
  body: { append: (n: El) => bodyKids.push(n) },
}
;(globalThis as Record<string, unknown>).fetch = async () => ({ json: async () => ({ ready: true, build }) })
;(globalThis as Record<string, unknown>).location = { reload: () => {} }
;(globalThis as Record<string, unknown>).Node = El

const path = '../../../bot/static/js/ui/update.js'
const u = (await import(path)) as { rememberBuild: (id: unknown) => void; watchForUpdate: () => void }
const tick = () => new Promise((r) => setTimeout(r, 5))

describe('the new-version bar', () => {
  test('stays away while the build is the one the page started with, and shows once when it changes', async () => {
    u.rememberBuild('aaaa')
    u.rememberBuild('bbbb') // only the first counts: it is what the page loaded with
    u.watchForUpdate()
    docListeners.visibilitychange!()
    await tick()
    expect(bodyKids).toHaveLength(0)
    build = 'cccc'
    docListeners.visibilitychange!()
    await tick()
    expect(bodyKids).toHaveLength(1)
    expect(bodyKids[0]!.className).toBe('updatebar')
    docListeners.visibilitychange!()
    await tick()
    expect(bodyKids).toHaveLength(1) // not twice
  })
  test('does nothing when the page is hidden', async () => {
    hiddenNow = true
    const before = bodyKids.length
    docListeners.visibilitychange!()
    await tick()
    expect(bodyKids).toHaveLength(before)
  })
})
