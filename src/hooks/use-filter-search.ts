'use client'

/**
 * Qarorlar › «Saytdan filtr boʻyicha olish»: the server search's state (lib/public-orders/filter-job), polled while it runs. The search lives on the server, so this hook only
 * WATCHES it. `onFinished` is called once when a search this page saw running ends.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { clearFilterSearch, getFilterCatalog, getFilterSearch, probeFilterCatalog, resumeFilterSearch, forgetFilterPlace, startFilterSearch, stopFilterSearch } from '@/lib/api-client'
import type { FilterCatalog, FilterOption, FilterSearch, FilterSearchState } from '@/core/public-orders'

const POLL_MS = 2000

export function useFilterSearch(onFinished?: (s: FilterSearchState) => void) {
  const [state, setState] = useState<FilterSearchState | null>(null)
  const was = useRef<string>('idle')
  const cb = useRef(onFinished)
  cb.current = onFinished

  const apply = useCallback((s: FilterSearchState) => {
    if (was.current === 'running' && s.phase !== 'running') cb.current?.(s)
    was.current = s.phase
    setState(s)
  }, [])
  const refresh = useCallback(async () => {
    const r = await getFilterSearch()
    if (r.ok) apply(r.data)
  }, [apply])
  useEffect(() => {
    void refresh()
  }, [refresh])

  const running = state?.phase === 'running'
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(t)
  }, [running, refresh])

  const start = useCallback(async (f: FilterSearch): Promise<string | null> => {
    const r = await startFilterSearch(f)
    if (!r.ok) return r.error
    was.current = 'running'
    setState(r.data)
    return null
  }, [])
  const stop = useCallback(async () => {
    const r = await stopFilterSearch()
    if (r.ok) apply(r.data)
  }, [apply])
  const resume = useCallback(async (filter?: FilterSearch): Promise<string | null> => {
    const r = await resumeFilterSearch(filter)
    if (!r.ok) return r.error
    was.current = 'running'
    setState(r.data)
    return null
  }, [])
  const clear = useCallback(async () => {
    const r = await clearFilterSearch()
    if (r.ok) apply(r.data)
  }, [apply])
  const forget = useCallback(async (key: string) => {
    const r = await forgetFilterPlace(key)
    if (r.ok) apply(r.data)
  }, [apply])
  return { state, running, start, stop, resume, forget, clear }
}

/**
 * The site's dictionaries for the filter form (courts, categories, document types), read only while `enabled` (the panel is open; the first read takes about half a
 * minute because of the pace in front of the site, then it is kept for a week). null while loading; an empty catalog (with `errors`) when the site could not be read,
 * so the form can fall back to typing an id.
 */
export function useFilterCatalog(type: FilterSearch['courtType'], instance: string, enabled: boolean): FilterCatalog | null {
  const [cat, setCat] = useState<FilterCatalog | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    setCat(null)
    void getFilterCatalog(type, instance || undefined).then((r) => {
      if (live) setCat(r.ok ? r.data : { courts: [], categories: [], documentTypes: [], judges: [], errors: { courts: r.error } })
    })
    return () => {
      live = false
    }
  }, [type, instance, enabled])
  return cat
}

/** The judges of the chosen court (asked when a court is chosen): null while loading or when no court is chosen, a list otherwise. */
export function useJudges(type: FilterSearch['courtType'], instance: string, courtId: string): FilterOption[] | null {
  const [judges, setJudges] = useState<FilterOption[] | null>(null)
  useEffect(() => {
    setJudges(null)
    if (!courtId) return
    let live = true
    void getFilterCatalog(type, instance || undefined, courtId).then((r) => {
      if (live) setJudges(r.ok ? r.data.judges : [])
    })
    return () => {
      live = false
    }
  }, [type, instance, courtId])
  return judges
}

/** The diagnostic button: what the site really sends for each dictionary, as text to read or copy. */
export function useFilterProbe() {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const run = useCallback(async (type: FilterSearch['courtType'], instance: string) => {
    setBusy(true)
    const r = await probeFilterCatalog(type, instance || undefined)
    setText(r.ok ? r.data.text : `Xato: ${r.error}`)
    setBusy(false)
  }, [])
  return { text, busy, run, clear: () => setText('') }
}
