/**
 * The Mini App's colour theme (bot/static/js/core/theme-core.js): «Avto» follows Telegram's own theme (at launch and live) and else the system, the person's
 * «Yorugʻ» / «Qorongʻi» is remembered and wins, and the head script (js/boot-theme.js) gives the same answer before the first paint.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const path = '../../../bot/static/js/core/theme-core.js'
const core = (await import(path)) as {
  schemeOf: (c: string) => 'light' | 'dark' | null
  launchBackground: (hash: string) => string
  createTheme: (d: unknown) => { mode: string; resolved: () => string; setMode: (m: string) => void; setTelegramParams: (p: unknown) => void; onChange: (fn: (r: string, m: string) => void) => () => void; apply: () => void }
}

function setup(opts: { hash?: string; stored?: string | null; systemDark?: boolean; noMatchMedia?: boolean; storageThrows?: boolean } = {}) {
  const store = new Map<string, string>()
  if (opts.stored != null) store.set('sud.theme', opts.stored)
  const dataset: Record<string, string> = {}
  let listener: (() => void) | null = null
  const query = { matches: !!opts.systemDark, addEventListener: (_: string, fn: () => void) => { listener = fn } }
  const win = opts.noMatchMedia ? {} : { matchMedia: () => query }
  const storage = opts.storageThrows
    ? { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
    : { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
  const t = core.createTheme({ win, hash: opts.hash ?? '', storage, doc: { documentElement: { dataset } } })
  t.apply()
  return { t, store, dataset, system: (dark: boolean) => { query.matches = dark; listener?.() } }
}
const params = (bg: string) => `#tgWebAppData=x&tgWebAppThemeParams=${encodeURIComponent(JSON.stringify({ bg_color: bg }))}`

describe('reading a colour', () => {
  test('light and dark by luminance, not by a plain number compare', () => {
    expect(core.schemeOf('#ffffff')).toBe('light')
    expect(core.schemeOf('#17212b')).toBe('dark') // Telegram's dark
    expect(core.schemeOf('#0f151d')).toBe('dark')
    expect(core.schemeOf('#8a9bb0')).toBe('light') // a mid-light blue-grey
    expect(core.schemeOf('#00ff00')).toBe('light') // bright green is light though its number is small
    expect(core.schemeOf('#404040')).toBe('dark')
    expect(core.schemeOf('nonsense')).toBeNull()
    expect(core.schemeOf('')).toBeNull()
  })
  test('the launch hash carries Telegram’s background', () => {
    expect(core.launchBackground(params('#17212b'))).toBe('#17212b')
    expect(core.launchBackground('#tgWebAppThemeParams=not-json')).toBe('')
    expect(core.launchBackground('')).toBe('')
  })
})

describe('«Avto»', () => {
  test('is the default and follows the system outside Telegram', () => {
    const s = setup({ systemDark: true })
    expect(s.t.mode).toBe('auto')
    expect(s.dataset.theme).toBe('dark')
    expect(s.dataset.themeMode).toBe('auto')
  })
  test('follows Telegram’s own theme at launch, over the system’s', () => {
    expect(setup({ hash: params('#17212b'), systemDark: false }).dataset.theme).toBe('dark')
    expect(setup({ hash: params('#ffffff'), systemDark: true }).dataset.theme).toBe('light')
  })
  test('keeps following: a theme_changed from Telegram and a change of the system', () => {
    const s = setup({ hash: params('#ffffff') })
    const seen: string[] = []
    s.t.onChange((r) => seen.push(r))
    s.t.setTelegramParams({ bg_color: '#17212b' })
    expect(s.dataset.theme).toBe('dark')
    s.t.setTelegramParams({ bg_color: '#17212b' }) // the same again: nothing to tell
    s.t.setTelegramParams({ bg_color: 'garbage' }) // not a colour: ignored
    s.t.setTelegramParams(null)
    expect(seen).toEqual(['dark'])
    const plain = setup({ systemDark: false })
    plain.system(true)
    expect(plain.dataset.theme).toBe('dark')
  })
  test('works with no matchMedia at all', () => {
    expect(setup({ noMatchMedia: true }).dataset.theme).toBe('light')
  })
})

describe('the person’s own choice', () => {
  test('wins over Telegram and the system, is remembered and is read back next time', () => {
    const s = setup({ hash: params('#17212b'), systemDark: true })
    s.t.setMode('light')
    expect(s.dataset.theme).toBe('light')
    expect(s.store.get('sud.theme')).toBe('light')
    s.t.setTelegramParams({ bg_color: '#17212b' })
    s.system(true)
    expect(s.dataset.theme).toBe('light') // a fixed choice does not follow
    const again = setup({ stored: 'light', systemDark: true })
    expect(again.t.mode).toBe('light')
    expect(again.dataset.theme).toBe('light')
    s.t.setMode('auto')
    expect(s.dataset.theme).toBe('dark') // back to following
  })
  test('refuses an unknown mode; a stored junk value is «Avto»; blocked storage still works for the session', () => {
    const s = setup({ stored: 'purple' })
    expect(s.t.mode).toBe('auto')
    s.t.setMode('purple')
    expect(s.t.mode).toBe('auto')
    const b = setup({ storageThrows: true })
    b.t.setMode('dark')
    expect(b.dataset.theme).toBe('dark')
  })
})

describe('the head script', () => {
  const src = readFileSync(new URL('../../../bot/static/js/boot-theme.js', import.meta.url), 'utf8')
  function run(o: { stored?: string; bg?: string; systemDark?: boolean }) {
    const dataset: Record<string, string> = {}
    const fn = new Function('localStorage', 'matchMedia', 'location', 'document', 'URLSearchParams', src)
    fn({ getItem: () => o.stored ?? null }, () => ({ matches: !!o.systemDark }), { hash: o.bg ? params(o.bg) : '' }, { documentElement: { dataset } }, URLSearchParams)
    return dataset
  }
  test('gives the same answer as the module', () => {
    for (const o of [{}, { systemDark: true }, { bg: '#17212b' }, { bg: '#ffffff', systemDark: true }, { stored: 'dark', bg: '#ffffff' }, { stored: 'light', systemDark: true }, { stored: 'bogus', systemDark: true }]) {
      const s = setup({ hash: o.bg ? params(o.bg) : '', stored: o.stored ?? null, systemDark: o.systemDark })
      expect(run(o)).toEqual({ theme: s.dataset.theme, themeMode: s.dataset.themeMode })
    }
  })
})
