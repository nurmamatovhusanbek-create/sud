'use client'

/**
 * useRegistryInbox: applies what the bot asked for to THIS browser's registry: «Kuzatuvga olish» / «Kuzatuvdan olish» pressed in the bot (lib/registry-inbox). The server flips its own side, but the
 * company lists of the app (home, Kuzatuv) live in `localStorage`, which only the page can write, so an open page asks the server for the waiting requests (at once and every
 * 15 s while it is visible) and applies them with `setWatched`. It only sets a flag on a record: nothing is scraped. Used by `shell/registry-inbox` (mounted once in the layout).
 */

import { useEffect } from 'react'
import { authHeaders } from '@/lib/api-client'
import { setWatched } from '@/lib/registry'
import { toast } from '@/lib/notify'

const POLL_MS = 15_000

interface Entry {
  tin: string
  on: boolean
  name: string
}

export function useRegistryInbox(): void {
  useEffect(() => {
    let alive = true
    const take = async () => {
      if (!alive || document.hidden) return
      try {
        const res = await fetch('/api/registry-inbox', { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: '{}', cache: 'no-store' })
        const j = (await res.json()) as { ok?: boolean; data?: { entries?: Entry[] } }
        if (!alive || !j?.ok || !Array.isArray(j.data?.entries)) return
        for (const e of j.data.entries) {
          if (!/^\d{9}$/.test(String(e.tin)) || typeof e.on !== 'boolean') continue
          setWatched(e.tin, e.name || undefined, e.on)
          toast.success(e.on ? 'Botdan: kuzatuvga olindi' : 'Botdan: kuzatuvdan olindi', { description: e.name || `STIR ${e.tin}` })
        }
      } catch {
        /* the server is restarting: the next look tries again */
      }
    }
    void take()
    const t = setInterval(() => void take(), POLL_MS)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])
}
