'use client'

/**
 * Qarorlar › «Saytdan filtr boʻyicha olish»: the server search's state (lib/public-orders/filter-job), polled while it runs. The search lives on the server, so this hook only
 * WATCHES it. `onFinished` is called once when a search this page saw running ends.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { clearFilterSearch, getCourts, getFilterSearch, startFilterSearch, stopFilterSearch } from '@/lib/api-client'
import type { CourtOption, FilterSearch, FilterSearchState } from '@/core/public-orders'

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
  const clear = useCallback(async () => {
    const r = await clearFilterSearch()
    if (r.ok) apply(r.data)
  }, [apply])
  return { state, running, start, stop, clear }
}

/** The site's court dictionary for a court type, read only while `enabled` (the panel is open): null while it loads, an empty list when it could not be read. */
export function useCourts(type: FilterSearch['courtType'], enabled: boolean): CourtOption[] | null {
  const [courts, setCourts] = useState<CourtOption[] | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    setCourts(null)
    void getCourts(type).then((r) => {
      if (live) setCourts(r.ok ? r.data.courts : [])
    })
    return () => {
      live = false
    }
  }, [type, enabled])
  return courts
}
