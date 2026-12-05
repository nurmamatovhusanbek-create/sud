'use client'

/** useDataGaps: the «Yetishmayotgan maʼlumotlar» card of the Kuzatuv page. Asks the server (database only) ONLY once the card is opened. */

import { useEffect, useState } from 'react'
import { getDataGaps } from '@/lib/api-client'
import type { CompanyGaps } from '@/lib/data-gaps-type'

export function useDataGaps(enabled: boolean) {
  const [data, setData] = useState<CompanyGaps[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const ctl = new AbortController()
    setLoading(true)
    void getDataGaps(ctl.signal).then((r) => {
      if (ctl.signal.aborted) return
      setLoading(false)
      if (r.ok) {
        setData(r.data.gaps)
        setError(null)
      } else setError(r.error)
    })
    return () => ctl.abort()
  }, [enabled])
  return { data, error, loading }
}
