'use client'

/**
 * useTelegramWatch: the «Telegram orqali kuzatilayotgan» list (companies the bot's admin approved). Read from the server when the page opens and every 20 s while it is visible (a local
 * read: no site is asked and nothing is started); `remove` takes one off (the ✕ on its card): what the app scraped for it stays, and the bot learns it in the app's next pull.
 */

import { useCallback, useEffect, useState } from 'react'
import { getTelegramWatch, removeTelegramWatchEntry, type TelegramWatchEntry } from '@/lib/api-client'

const POLL_MS = 20_000

export function useTelegramWatch(): { entries: TelegramWatchEntry[]; remove: (tin: string) => Promise<string | null> } {
  const [entries, setEntries] = useState<TelegramWatchEntry[]>([])
  useEffect(() => {
    let alive = true
    const take = async () => {
      if (!alive || document.hidden) return
      const r = await getTelegramWatch()
      if (alive && r.ok) setEntries(r.data)
    }
    void take()
    const t = setInterval(() => void take(), POLL_MS)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])
  const remove = useCallback(async (tin: string): Promise<string | null> => {
    const r = await removeTelegramWatchEntry(tin)
    if (!r.ok) return r.error
    setEntries(r.data)
    return null
  }, [])
  return { entries, remove }
}
