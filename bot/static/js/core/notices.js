// The notification count the bell shows. The page does NOT keep asking: it learns the count when it opens (`/api/me` carries it), looks again once an hour while it stays open
// (Telegram keeps a Mini App alive for days) and when the person opens the list. The same events also arrive in the chat as messages, so nothing here needs to be fast.
import { api } from './api.js'

const HOUR = 60 * 60_000
let unread = 0
let checked = Date.now()
let started = false
const subs = new Set()

export const unreadCount = () => unread
/** the bell and its list follow the count; returns the function that stops following */
export function onUnread(fn) { subs.add(fn); return () => subs.delete(fn) }
export function setUnread(n) {
  const next = Math.max(0, Number(n) || 0)
  if (next === unread) return
  unread = next
  subs.forEach((fn) => fn(unread))
}

/** one look at the server (the bell only; the list screen asks for the notices themselves) */
export async function checkNotices() {
  try {
    const j = await api.notices()
    checked = Date.now()
    setUnread(j.unread)
  } catch { /* offline or asleep: the next look will bring it */ }
}

/** start once: `initial` is the count the first `/api/me` carried; then one look an hour, and one when the page comes back to the front after more than an hour */
export function watchNotices(initial) {
  setUnread(initial)
  checked = Date.now()
  if (started) return
  started = true
  setInterval(checkNotices, HOUR)
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - checked >= HOUR) void checkNotices() })
}
