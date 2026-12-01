'use client'

import { useEffect, useRef } from 'react'

/**
 * Ask the server for a running job's state every `ms` while `active`, and only while this tab is the one being looked at: a hidden tab asks nothing and asks once
 * the moment it is shown again. (A background tab used to keep polling for hours, and every tab left open on Qarorlar multiplied the requests.)
 */
export function usePoll(active: boolean, ms: number, refresh: () => void): void {
  const fn = useRef(refresh)
  fn.current = refresh // the caller's function may be new on every render: the timer must not restart with it
  useEffect(() => {
    if (!active) return
    const go = () => fn.current()
    let t: ReturnType<typeof setInterval> | null = null
    const start = () => {
      if (t === null) t = setInterval(go, ms)
    }
    const stop = () => {
      if (t !== null) clearInterval(t)
      t = null
    }
    const onVisible = () => {
      if (document.hidden) stop()
      else {
        go()
        start()
      }
    }
    if (!document.hidden) start()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [active, ms])
}
