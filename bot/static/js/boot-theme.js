// Runs in <head> before the first paint: sets the colour theme from the stored choice, Telegram's own colour or the system, so a dark phone never flashes white.
// The same rule as js/core/theme-core.js (which then takes over and keeps it current); this file may not import anything.
(function () {
  var mode = 'auto'
  try { var v = localStorage.getItem('sud.theme'); if (v === 'light' || v === 'dark') mode = v } catch (e) { /* blocked */ }
  var scheme = mode
  if (mode === 'auto') {
    scheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    try {
      var bg = JSON.parse(new URLSearchParams(location.hash.slice(1)).get('tgWebAppThemeParams') || '{}').bg_color
      var m = /^#?([0-9a-f]{6})$/i.exec(bg || '')
      if (m) {
        var n = parseInt(m[1], 16)
        var lin = function (x) { var c = x / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
        scheme = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255) > 0.18 ? 'light' : 'dark'
      }
    } catch (e) { /* keep the system's */ }
  }
  document.documentElement.dataset.theme = scheme
  document.documentElement.dataset.themeMode = mode
})()
