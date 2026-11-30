/** Text for matching what a person types against names: lower case, no apostrophes of any kind (the Uzbek «oʻ» / «gʻ» are typed as o', o‘, oʻ or plain o). */
export const normalizeQuery = (s: string): string => s.toLowerCase().replace(/[ʻʼ'‘’`´]/g, '')

/** Does `name` contain what was typed (both normalised)? An empty query matches everything. */
export const matchesQuery = (name: string, query: string): boolean => {
  const q = normalizeQuery(query.trim())
  return !q || normalizeQuery(name).includes(q)
}
