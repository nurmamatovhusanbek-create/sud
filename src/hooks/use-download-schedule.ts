'use client'

/**
 * Qarorlar › «Avtomatik yuklash jadvali»: the schedule's settings and state (lib/public-orders/download-schedule). Read once when the card is opened and then every
 * 15 s while it stays open; closed, it asks for nothing. Saving a change is the click that can switch the schedule on.
 */

import { useCallback, useEffect, useState } from 'react'
import { getDownloadSchedule, resetSchedule, runScheduleNow, saveDownloadSchedule, type ScheduleView } from '@/lib/api-client'
import type { ScheduleConfig } from '@/core/orders-schedule'

const POLL_MS = 15_000

export function useDownloadSchedule(open: boolean) {
  const [view, setView] = useState<ScheduleView | null>(null)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    const r = await getDownloadSchedule()
    if (r.ok) setView(r.data)
  }, [])
  useEffect(() => {
    if (!open) return
    void refresh()
    const t = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(t)
  }, [open, refresh])

  const run = useCallback(async (call: () => Promise<{ ok: true; data: ScheduleView } | { ok: false; error: string }>): Promise<boolean> => {
    const r = await call()
    if (r.ok) {
      setView(r.data)
      setError('')
      return true
    }
    setError(r.error)
    return false
  }, [])

  return {
    view,
    error,
    save: (c: ScheduleConfig) => run(() => saveDownloadSchedule(c)),
    now: () => run(runScheduleNow),
    reset: () => run(resetSchedule),
  }
}
