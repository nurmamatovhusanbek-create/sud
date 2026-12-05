// The Mini App's own end of Telegram's client protocol, with every outside thing passed in (window, location hash, storage, document) so it runs without a browser
// in a test. There is NO external script: the page talks to the Telegram client with the same two messages Telegram's own library sends
// (`TelegramWebviewProxy.postEvent` in the mobile apps, `postMessage` to the parent frame in Telegram Web and Desktop) and listens for its answers.
//
// What it does: tells Telegram the page is ready (its loading placeholder goes away), expands the sheet, asks for FULLSCREEN where the client can (Bot API 8.0+,
// on by default on phones, a toggle everywhere), follows the safe areas (the status bar and Telegram's own buttons float over a fullscreen page, so the shell
// pads itself by them), keeps a vertical swipe from closing the page while it is fullscreen, and matches the header colour to the page.

/** `8.0` from `tgWebAppVersion`; 0 when it is not there (the page is not inside Telegram) */
export const versionOf = (hash) => parseFloat(new URLSearchParams(hash.replace(/^#/, '')).get('tgWebAppVersion') || '0') || 0

const PREF = 'sud.fullscreen'

/** the page's ground colour as `#rrggbb`, or null when the stylesheet says something else */
function canvasColour(win, doc) {
  try {
    const v = win.getComputedStyle(doc.documentElement).getPropertyValue('--bg-canvas').trim()
    return /^#[0-9a-f]{6}$/i.test(v) ? v : null
  } catch { return null }
}

export function createTelegram({ win, hash, storage, doc }) {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const version = versionOf(hash)
  const platform = params.get('tgWebAppPlatform') || 'unknown'
  const phone = platform === 'ios' || platform === 'android'
  // fullscreen is a phone thing: on a laptop the page stays in its window (no request, no toggle)
  const can = { fullscreen: version >= 8.0 && phone, safeArea: version >= 8.0, swipe: version >= 7.7 }
  const handlers = new Map()
  const watchers = new Set()
  const subscribers = new Map()
  let fullscreen = false
  let started = false
  let requested = false
  const got = { safe: false, content: false }
  /** the last events the client sent (type + data), for the diagnostics page (`/app?debug=1`) */
  const events = []

  const read = () => { try { return storage.getItem(PREF) } catch { return null } }
  const write = (v) => { try { storage.setItem(PREF, v) } catch { /* private mode: the choice just is not remembered */ } }

  /** one message to the Telegram client */
  function post(type, data = '') {
    try {
      if (win.TelegramWebviewProxy && typeof win.TelegramWebviewProxy.postEvent === 'function') win.TelegramWebviewProxy.postEvent(type, JSON.stringify(data))
      else if (win.parent && win.parent !== win) win.parent.postMessage(JSON.stringify({ eventType: type, eventData: data }), '*')
    } catch { /* not inside a client that listens: nothing to tell */ }
  }

  function receive(type, data) {
    let d = data
    if (typeof d === 'string') { try { d = JSON.parse(d) } catch { /* keep the text */ } }
    events.push({ type: String(type), data: JSON.stringify(d ?? null).slice(0, 120) })
    if (events.length > 30) events.shift()
    const fn = handlers.get(type)
    const payload = d && typeof d === 'object' ? d : {}
    if (fn) fn(payload)
    for (const sub of subscribers.get(type) || []) sub(payload)
  }

  const px = (v) => `${Math.max(0, Math.round(Number(v) || 0))}px`
  /** the safe area is exposed as CSS variables (`--tg-safe-*`, `--tg-content-safe-*`) that the shell's padding reads */
  function insets(kind, d) {
    const root = doc.documentElement
    for (const side of ['top', 'right', 'bottom', 'left']) root.style.setProperty(`--tg-${kind}-${side}`, px(d[side]))
  }

  function setFullscreen(on) {
    fullscreen = on
    doc.documentElement.dataset.fullscreen = on ? '1' : '0'
    // while the page is fullscreen a swipe down must scroll, not close it
    if (can.swipe) post('web_app_setup_swipe_behavior', { allow_vertical_swipe: !on })
    watchers.forEach((fn) => fn(on))
  }

  handlers.set('fullscreen_changed', (d) => {
    setFullscreen(!!d.is_fullscreen)
    if (d.is_fullscreen && !phone) post('web_app_exit_fullscreen') // a laptop client that came up fullscreen (an old choice) is put back in its window
  })
  // `ALREADY_FULLSCREEN` is an answer to a request made when it already was: the state is known, not a failure
  handlers.set('fullscreen_failed', (d) => { if (d.error === 'ALREADY_FULLSCREEN') setFullscreen(true) })
  handlers.set('safe_area_changed', (d) => { got.safe = true; delete doc.documentElement.dataset.safe; insets('safe', d) })
  handlers.set('content_safe_area_changed', (d) => { got.content = true; insets('content-safe', d) })

  // Where the client hands its answers over differs by app: Telegram's own library defines all of these, so a page that does not may hear nothing
  // (Android calls `Telegram.WebView.receiveEvent`, iOS `TelegramGameProxy.receiveEvent`, some builds the flat `TelegramGameProxy_receiveEvent`)
  win.Telegram = win.Telegram || {}
  win.Telegram.WebView = { ...(win.Telegram.WebView || {}), receiveEvent: receive }
  win.TelegramGameProxy = { ...(win.TelegramGameProxy || {}), receiveEvent: receive }
  win.TelegramGameProxy_receiveEvent = receive
  win.addEventListener('message', (e) => {
    if (e.source !== win.parent) return // only the client that frames this page
    try {
      const m = JSON.parse(e.data)
      if (m && typeof m.eventType === 'string') receive(m.eventType, m.eventData)
    } catch { /* not for us */ }
  })

  // ---- when the client does not answer ------------------------------------------------------------------------------------------------------------
  // The layout must stay out of the status bar and Telegram's own buttons even if the answer never comes. After a short wait, on a phone that was asked for
  // fullscreen and whose page really is as tall as the screen, a guess is used (the browser's own `env()` value when it gives one, else a typical one); the
  // client's real numbers replace it the moment they arrive.
  const GUESS = { ios: { top: 52, bottom: 34 }, android: { top: 28, bottom: 0 } }
  const CONTENT_TOP = 56 // the row of Telegram's own buttons (Close, the arrow, the dots) under the status bar
  function envPx(side) {
    try {
      const el = doc.createElement('div')
      el.style.paddingTop = `env(safe-area-inset-${side})`
      doc.body.append(el)
      const v = parseFloat(win.getComputedStyle(el).paddingTop) || 0
      el.remove()
      return v
    } catch { return 0 }
  }
  const tall = () => !!(win.screen && win.screen.height > 0 && win.innerHeight >= win.screen.height - 12)
  function guess() {
    if (got.safe || !phone || !can.fullscreen || !requested || !(fullscreen || tall())) return
    const g = GUESS[platform]
    doc.documentElement.dataset.safe = 'guess'
    insets('safe', { top: envPx('top') || g.top, bottom: envPx('bottom') || g.bottom, left: 0, right: 0 })
    if (!got.content) insets('content-safe', { top: CONTENT_TOP, right: 0, bottom: 0, left: 0 })
  }

  function paintClient() {
    const ground = canvasColour(win, doc)
    post('web_app_set_header_color', ground ? { color: ground } : { color_key: 'bg_color' })
    if (ground) { post('web_app_set_background_color', { color: ground }); post('web_app_set_bottom_bar_color', { color: ground }) }
  }

  // ---- fingerprint / face (Bot API 7.2 BiometricManager) ---------------------------------------------------------------------------------------------
  // Telegram keeps one secret per bot on the phone, behind the phone's own biometric check, and hands it back only after that check. Every call is one message and one answer.
  const bioCan = version >= 7.2
  /** send `type`, resolve with the first `answer` event (or null after `ms`: the client did not reply) */
  function ask(type, data, answer, ms = 8000) {
    return new Promise((resolve) => {
      let off = () => {}
      const timer = typeof win.setTimeout === 'function' ? win.setTimeout(() => { off(); resolve(null) }, ms) : 0
      off = (() => {
        const set = subscribers.get(answer) || new Set()
        const fn = (d) => { off(); if (timer) win.clearTimeout(timer); resolve(d) }
        set.add(fn)
        subscribers.set(answer, set)
        return () => set.delete(fn)
      })()
      post(type, data)
    })
  }
  const biometry = {
    supported: bioCan,
    /** `{ available, access_granted, token_saved }` or null (no biometric manager in this client) */
    async info() {
      if (!bioCan) return null
      const d = await ask('web_app_biometry_init', '', 'biometry_info_received', 5000)
      return d && typeof d === 'object' ? d : null
    },
    /**
     * why biometry can or cannot be used right now: 'unsupported' (old Telegram), 'silent' (the client did not answer: Telegram Desktop / Web have none), 'unavailable' (no fingerprint or face set up
     * on the phone, or this device has none), 'denied' (the person refused this bot: it is switched on again in Telegram's settings for the bot), 'ready'
     */
    async status() {
      if (!bioCan) return 'unsupported'
      const i = await this.info()
      if (!i) return 'silent'
      if (!i.available) return 'unavailable'
      return i.access_granted ? 'ready' : i.access_requested ? 'denied' : 'ready'
    },
    /** Telegram's own screen where the person switches this bot's biometric access on again (works after the bot asked once and was refused) */
    openSettings() { if (bioCan) post('web_app_biometry_open_settings') },
    /** the phone's own check; resolves the saved secret, or '' when the person said no / nothing is saved / it is not available */
    async secret(reason) {
      let i = await this.info()
      if (!i || !i.available) return ''
      if (!i.access_granted) {
        i = await ask('web_app_biometry_request_access', { reason }, 'biometry_info_received', 60000)
        if (!i || !i.access_granted) return ''
      }
      const r = await ask('web_app_biometry_request_auth', { reason }, 'biometry_auth_requested', 60000)
      return r && r.status === 'authorized' && typeof r.token === 'string' ? r.token : ''
    },
    /** keep `token` behind the phone's check (asks for permission the first time); true when it was saved */
    async save(token, reason) {
      let i = await this.info()
      if (!i || !i.available) return false
      if (!i.access_granted) {
        i = await ask('web_app_biometry_request_access', { reason }, 'biometry_info_received', 60000)
        if (!i || !i.access_granted) return false
      }
      const r = await ask('web_app_biometry_update_token', { token }, 'biometry_token_updated', 60000)
      return !!r && r.status === 'updated'
    },
  }

  /** does this client's person want fullscreen now: their own earlier choice, else yes on a phone */
  const wanted = () => (read() === '1' ? true : read() === '0' ? false : phone)

  return {
    version, platform, can, biometry,
    isFullscreen: () => fullscreen,
    /** called with true/false whenever the fullscreen state changes */
    onFullscreen: (fn) => { watchers.add(fn); return () => watchers.delete(fn) },
    /** the person's button: remembered, so the next launch does the same */
    toggleFullscreen() {
      if (!can.fullscreen) return
      write(fullscreen ? '0' : '1')
      if (!fullscreen) requested = true
      post(fullscreen ? 'web_app_exit_fullscreen' : 'web_app_request_fullscreen')
    },
    /** call once, as soon as the page is up */
    start() {
      if (started || !version) return
      started = true
      post('web_app_ready')
      post('web_app_expand')
      // the header, the page background and the bottom bar take the page's own ground colour (the palette's `--canvas`, read from the CSS: the one place a colour is decided);
      // without one (an unusual value) Telegram's own background is used for the header
      paintClient()
      if (can.safeArea) { post('web_app_request_safe_area'); post('web_app_request_content_safe_area') }
      if (can.fullscreen && wanted()) { requested = true; post('web_app_request_fullscreen') }
      if (typeof win.setTimeout === 'function') win.setTimeout(guess, 1500)
    },
    /** the page changed colour (the theme switch, Telegram's own theme): the header, the background and the bottom bar follow */
    refreshColours() { if (started) paintClient() },
    /** call `fn(data)` for every event of this type the client sends (besides the page's own handling); returns the way to stop */
    subscribe(type, fn) {
      const set = subscribers.get(type) || new Set()
      set.add(fn)
      subscribers.set(type, set)
      return () => set.delete(fn)
    },
    /** what the page knows about the client, for the diagnostics page */
    diagnostics: () => ({ version, platform, can, fullscreen, requested, gotSafe: got.safe, gotContent: got.content, events: events.slice(-12) }),
    /** for tests: what the client would send us, and the fallback guess now */
    receive,
    guess,
  }
}
