'use client'

/** useSharedOpponents: the «Umumiy raqiblar» card of the Kuzatuv page. Asks the server (database only) ONLY once the card is opened. */

import { useEffect, useState } from 'react'
import { getSharedOpponents } from '@/lib/api-client'
import type { SharedOpponent } from '@/lib/shared-opponents-type'

export function useSharedOpponents(enabled: boolean) {
  const [data, setData] = useState<SharedOpponent[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const ctl = new AbortController()
    setLoading(true)
    void getSharedOpponents(ctl.signal).then((r) => {
      if (ctl.signal.aborted) return
      setLoading(false)
      if (r.ok) {
        setData(r.data.opponents)
        setError(null)
      } else setError(r.error)
    })
    return () => ctl.abort()
  }, [enabled])
  return { data, error, loading }
}
