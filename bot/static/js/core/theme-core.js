// The page's colour theme: «Avto» (follows Telegram's own theme, else the system, and keeps following while the page is open), or the person's own
// «Yorugʻ» / «Qorongʻi» (remembered). Every outside thing is passed in (window, launch hash, storage, document) so it runs without a browser in a test.
// `js/boot-theme.js` repeats the short first step (stored choice, Telegram's colour, the system) as a classic script in <head>, so the first paint is already right.

export const MODES = ['auto', 'light', 'dark']
const KEY = 'sud.theme'

/** `light` | `dark` for a colour like `#17212b` (relative luminance, not a plain number compare), or null when it is not a colour */
export function schemeOf(colour) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(colour || '').trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
  return lum > 0.18 ? 'light' : 'dark'
}

/** Telegram's `bg_color` from the launch hash (`tgWebAppThemeParams`), or '' */
export function launchBackground(hash) {
  try { return JSON.parse(new URLSearchParams(hash.replace(/^#/, '')).get('tgWebAppThemeParams') || '{}').bg_color || '' } catch { return '' }
}

export function createTheme({ win, hash, storage, doc }) {
  const watchers = new Set()
  let background = launchBackground(hash)
  const query = typeof win.matchMedia === 'function' ? win.matchMedia('(prefers-color-scheme: dark)') : null

  const read = () => { try { const v = storage.getItem(KEY); return MODES.includes(v) ? v : 'auto' } catch { return 'auto' } }
  const write = (v) => { try { storage.setItem(KEY, v) } catch { /* private mode: the choice just is not remembered */ } }
  let mode = read()

  /** what the page shows now */
  const resolved = () => (mode !== 'auto' ? mode : schemeOf(background) || (query && query.matches ? 'dark' : 'light'))

  let shown = ''
  function apply() {
    const next = resolved()
    const root = doc.documentElement
    root.dataset.themeMode = mode
    if (next === shown) return
    shown = next
    root.dataset.theme = next
    watchers.forEach((fn) => fn(next, mode))
  }

  // the system theme changing while the page is open (only matters in «Avto»)
  if (query) {
    const on = () => { if (mode === 'auto') apply() }
    if (typeof query.addEventListener === 'function') query.addEventListener('change', on)
    else if (typeof query.addListener === 'function') query.addListener(on)
  }

  return {
    get mode() { return mode },
    resolved,
    /** the person's choice: remembered, applied at once */
    setMode(next) {
      if (!MODES.includes(next) || next === mode) return
      mode = next
      write(next)
      apply()
    },
    /** Telegram's `theme_changed` event (its `theme_params`): matters in «Avto» */
    setTelegramParams(params) {
      const bg = params && typeof params === 'object' ? params.bg_color : ''
      if (typeof bg === 'string' && schemeOf(bg)) background = bg
      apply()
    },
    /** called with (resolved, mode) whenever what is shown changes; returns the way to stop */
    onChange: (fn) => { watchers.add(fn); return () => watchers.delete(fn) },
    apply,
  }
}
