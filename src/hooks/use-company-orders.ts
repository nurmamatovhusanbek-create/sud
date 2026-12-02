'use client'

/**
 * useCompanyOrders: one page of the published court orders whose case has this company as a party (the parties job's result), read from the local archive
 * (`/api/public-orders/library?q=<STIR>`: a nine-digit STIR finds exactly the orders of the cases where a party has it). Local disk only: never a site.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { getPartyHistory, getPublicOrdersLibrary, type LibraryPage } from '@/lib/api-client'
import type { PartyHistory } from '@/core/party-history'

export function useCompanyOrders(stir: string, page: number, size: number): { data: LibraryPage | null; loading: boolean } {
  const [data, setData] = useState<LibraryPage | null>(null)
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const load = useCallback(async () => {
    const mine = ++seq.current
    const r = await getPublicOrdersLibrary({ q: stir, status: 'all', court: '', instance: '', page, size })
    if (mine !== seq.current) return
    setLoading(false)
    setData(r.ok ? r.data : null)
  }, [stir, page, size])
  useEffect(() => {
    setLoading(true)
    void load()
  }, [load])
  useEffect(() => {
    setData(null)
  }, [stir])
  return { data, loading }
}

/** the figures about the company across ALL its orders (not the page): roles, how the standing orders ended, the busiest courts and judges */
export function usePartyHistory(stir: string): PartyHistory | null {
  const [h, setH] = useState<PartyHistory | null>(null)
  useEffect(() => {
    let alive = true
    setH(null)
    void getPartyHistory(stir).then((r) => {
      if (alive && r.ok) setH(r.data)
    })
    return () => {
      alive = false
    }
  }, [stir])
  return h
}
