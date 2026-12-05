'use client'

/**
 * useBillsAnalysis: the «Tahlil» card of the Toʻlovlar tab. It asks the server (database only, no site) ONLY once the card is opened (`enabled`), and again when the
 * company's stored bill count changes (`version`): nothing is read for a person who never opens it.
 */

import { useEffect, useState } from 'react'
import { getBillsAnalysis } from '@/lib/api-client'
import type { BillsAnalysis } from '@/lib/bills-analysis-type'

export function useBillsAnalysis(stir: string | undefined, enabled: boolean, version: number) {
  const [data, setData] = useState<BillsAnalysis | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!stir || !enabled) return
    const ctl = new AbortController()
    setLoading(true)
    void getBillsAnalysis(stir, ctl.signal).then((r) => {
      if (ctl.signal.aborted) return
      setLoading(false)
      if (r.ok) {
        setData(r.data.analysis)
        setError(null)
      } else setError(r.error)
    })
    return () => ctl.abort()
  }, [stir, enabled, version])

  useEffect(() => setData(null), [stir])
  return { data, error, loading }
}
