// The page's one theme (see theme-core.js for what it does).
import { createTheme } from './theme-core.js'

let storage = null
try { storage = window.localStorage } catch { /* blocked: the choice is not remembered */ }

export const theme = createTheme({ win: window, hash: location.hash, storage: storage || { getItem: () => null, setItem: () => {} }, doc: document })
