'use client'

/**
 * Qarorlar › «Tomonlar»: the parties job's state and what the database holds (lib/public-orders/party-job), read when the card is opened and polled while the job runs.
 * The job lives on the server, so this only WATCHES it. `onFinished` is called once when a run this page saw running ends.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { clearPartiesJob, getPartiesGap, getPartiesJob, startPartiesJob, stopPartiesJob } from '@/lib/api-client'
import type { PartiesGap, PartiesView } from '@/core/order-parties'
import { usePoll } from './use-poll'

const POLL_MS = 4000

export function usePartiesJob(open: boolean, onFinished?: (v: PartiesView) => void) {
  const [view, setView] = useState<PartiesView | null>(null)
  const was = useRef('idle')
  const last = useRef('')
  const cb = useRef(onFinished)
  cb.current = onFinished

  const apply = useCallback((v: PartiesView) => {
    if (was.current === 'running' && v.state.phase !== 'running') cb.current?.(v)
    was.current = v.state.phase
    const j = JSON.stringify(v)
    if (j === last.current) return
    last.current = j
    setView(v)
  }, [])
  const refresh = useCallback(async () => {
    const r = await getPartiesJob()
    if (r.ok) apply(r.data)
  }, [apply])
  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  const running = view?.state.phase === 'running'
  usePoll(open && !!running, POLL_MS, () => void refresh())

  const start = useCallback(
    async (scope: 'downloaded' | 'all'): Promise<string | null> => {
      const r = await startPartiesJob(scope)
      if (!r.ok) return r.error
      was.current = 'running'
      apply(r.data)
      return null
    },
    [apply],
  )
  const stop = useCallback(async () => {
    const r = await stopPartiesJob()
    if (r.ok) apply(r.data)
  }, [apply])
  const clear = useCallback(async () => {
    const r = await clearPartiesJob()
    if (r.ok) apply(r.data)
  }, [apply])

  // the per-company count of cases the orders show that the company's own lists do not (a count only, asked by a click)
  const [gap, setGap] = useState<PartiesGap | null>(null)
  const [gapBusy, setGapBusy] = useState(false)
  const [gapError, setGapError] = useState('')
  const countGap = useCallback(async () => {
    setGapBusy(true)
    const r = await getPartiesGap()
    setGapBusy(false)
    if (r.ok) {
      setGap(r.data)
      setGapError('')
    } else setGapError(r.error)
  }, [])
  return { view, running, start, stop, clear, gap, gapBusy, gapError, countGap }
}
