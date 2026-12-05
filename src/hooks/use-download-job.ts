'use client'

/**
 * Qarorlar › «Barchasini yuklash»: the server job's state (lib/public-orders/download-job), polled while it runs. The job lives on the server, so this hook only
 * WATCHES it: leaving the page and coming back finds it still running (or its report waiting). `onFinished` is called once when a job this page saw running ends.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePoll } from './use-poll'
import { clearDownloadJob, getDownloadJob, getDownloadLanes, setDownloadLanes, startDownloadJob, stopDownloadJob } from '@/lib/api-client'
import { DOWNLOAD_LANES, type DownloadJobState } from '@/core/public-orders'

const POLL_MS = 3000

export function useDownloadJob(onFinished?: (s: DownloadJobState) => void) {
  const [job, setJob] = useState<DownloadJobState | null>(null)
  const was = useRef<string>('idle')
  const last = useRef('')
  const cb = useRef(onFinished)
  cb.current = onFinished

  const apply = useCallback((s: DownloadJobState) => {
    // the job this page watched running has ended: say so once (a report found on arrival is shown, not announced again)
    if (was.current === 'running' && s.phase !== 'running') cb.current?.(s)
    was.current = s.phase
    // an answer that says nothing new changes nothing: no re-render of the whole panel
    const j = JSON.stringify(s)
    if (j === last.current) return
    last.current = j
    setJob(s)
  }, [])

  const refresh = useCallback(async () => {
    const r = await getDownloadJob()
    if (r.ok) apply(r.data)
  }, [apply])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const running = job?.phase === 'running'
  usePoll(running, POLL_MS, () => void refresh())

  const start = useCallback(async (ids: string[]): Promise<string | null> => {
    const r = await startDownloadJob(ids)
    if (!r.ok) return r.error
    was.current = 'running'
    last.current = JSON.stringify(r.data)
    setJob(r.data)
    return null
  }, [])
  const stop = useCallback(async () => {
    const r = await stopDownloadJob()
    if (r.ok) apply(r.data)
  }, [apply])
  const clear = useCallback(async () => {
    const r = await clearDownloadJob()
    if (r.ok) apply(r.data)
  }, [apply])

  // how many files are downloaded at once (the person's setting, kept on the server; the job reads it before each order, so a change applies at once)
  const [lanes, setLanesState] = useState<number>(DOWNLOAD_LANES.default)
  useEffect(() => {
    void getDownloadLanes().then((r) => {
      if (r.ok) setLanesState(r.data.lanes)
    })
  }, [])
  const setLanes = useCallback(async (n: number): Promise<string | null> => {
    const r = await setDownloadLanes(n)
    if (!r.ok) return r.error
    setLanesState(r.data.lanes)
    return null
  }, [])

  return { job, running, start, stop, clear, lanes, setLanes }
}
