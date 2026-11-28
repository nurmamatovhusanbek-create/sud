// Who is using the page and what is open to them. The server decides (every call is checked there); this only hides what would be refused.
import { api } from './api.js'

let current = null

export async function loadMe() {
  const j = await api.me()
  current = j.me
  return current
}
export const me = () => current
/** is this function open to the person (`hearings`, `bills`, `orders`, `companies`, `cases`, `files`, `ask`, `remind`) */
export const can = (key) => !!current?.feats?.[key]
export const isAdmin = () => !!current?.admin
export function setMe(next) { current = next }
