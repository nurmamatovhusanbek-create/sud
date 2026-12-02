'use client'

/** Mounted once in the layout: takes what the bot asked for («Kuzatuvga olish» / «Kuzatuvdan olish») and applies it to this browser's registry (hooks/use-registry-inbox). Renders nothing. */

import { useRegistryInbox } from '@/hooks/use-registry-inbox'

export function RegistryInbox() {
  useRegistryInbox()
  return null
}
