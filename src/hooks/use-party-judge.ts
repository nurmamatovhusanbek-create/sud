'use client'

import { useCallback, useEffect, useState } from 'react'
import { applyPartyTin, checkPartyTin, listPartyJudge } from '@/lib/api-client'
import type { JudgeCompany, Unresolved } from '@/core/order-parties'

const PAGE = 15

/**
 * «Qoʻlda tasdiqlash»: the company names the matching could not settle, one page at a time (a local read, loaded when the card is opened), the check of a STIR the person typed (asks orginfo,
 * on their click) and their confirmation (signs the STIR on every party of that name).
 */
export function usePartyJudge(open: boolean) {
  const [rows, setRows] = useState<Unresolved[]>([])
  const [total, setTotal] = useState(0)
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async (nextQ: string, nextOffset: number) => {
    setBusy(true)
    const r = await listPartyJudge(nextQ, nextOffset, PAGE)
    setBusy(false)
    if (r.ok) {
      setRows(r.data.rows)
      setTotal(r.data.total)
      setError('')
    } else setError(r.error)
  }, [])

  useEffect(() => {
    if (open) void load(q, offset)
  }, [open, q, offset, load])

  const check = useCallback(async (tin: string): Promise<{ company: JudgeCompany } | { error: string }> => {
    const r = await checkPartyTin(tin)
    return r.ok ? r.data : { error: r.error }
  }, [])

  /** the person said yes: sign `tin` on the name's parties; the page is read again */
  const apply = useCallback(
    async (fold: string, tin: string): Promise<{ parties: number; cases: number } | { error: string }> => {
      const r = await applyPartyTin(fold, tin)
      if (!r.ok) return { error: r.error }
      await load(q, offset)
      return r.data
    },
    [load, q, offset],
  )

  return { rows, total, q, setQ: (v: string) => { setOffset(0); setQ(v) }, offset, page: PAGE, setOffset, busy, error, check, apply, reload: () => load(q, offset) }
}
