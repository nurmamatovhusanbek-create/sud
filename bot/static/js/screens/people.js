// How a person is shown in the admin screens: a name (or the ID), initials for the avatar, and one status word.
export const personName = (u) => (u.name ? u.name.replace(/_/g, ' ') : `ID ${u.id}`)

export function initials(name, id) {
  const words = (name || '').replace(/_/g, ' ').split(/\s+/).filter(Boolean)
  if (words.length) return words.slice(0, 2).map((w) => w[0]).join('')
  return String(id).slice(-2)
}

/** the status pill: Toʻliq (every function), Cheklangan (some), Hech narsa, Bloklangan */
export function stateOf(u, features) {
  const n = features.filter((f) => u.feats[f.key]).length
  if (u.role === 'blocked') return { kind: 'bad', label: 'Bloklangan' }
  if (n === features.length) return { kind: 'done', label: 'Toʻliq' }
  if (n === 0) return { kind: 'void', label: 'Hech narsa' }
  return { kind: 'live', label: `${n}/${features.length} boʻlim` }
}
