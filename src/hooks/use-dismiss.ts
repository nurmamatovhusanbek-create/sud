'use client'

/**
 * useDismiss: close a dropdown, popover or open card when the person presses somewhere ELSE or hits Escape.
 *
 * The click is listened for in the CAPTURE phase: a bubbling click handler on the document (the old way) never hears a click whose target stopped its
 * propagation, so a panel stayed open «after the mouse was clicked other places». It closes on the CLICK, not on the press: closing a card on the press shifts the page
 * under the pointer and the click then lands on something else (the next card's header moved up and was missed). `ignoreDialogs` leaves alone presses inside a dialog or a pop-up message (a confirm
 * dialog opened FROM the card must not close the card); `keep` holds the thing open while something in it is running (a card showing a job's progress).
 */

import { useEffect, useRef, type RefObject } from 'react'

const DIALOGS = '[role="dialog"], [role="alertdialog"], [data-sonner-toaster]'

export function useDismiss(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  opts: { keep?: boolean; ignoreDialogs?: boolean; escape?: boolean } = {},
): void {
  const cb = useRef({ onClose, opts })
  cb.current = { onClose, opts }
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => {
      const { onClose: close, opts: o } = cb.current
      if (o.keep) return
      const t = e.target
      if (!(t instanceof Node) || !t.isConnected) return // the target left the page while it was clicked (a row that re-rendered): not an outside click
      if (ref.current?.contains(t)) return
      if (o.ignoreDialogs && t instanceof Element && t.closest(DIALOGS)) return
      close()
    }
    const key = (e: KeyboardEvent) => {
      const { onClose: close, opts: o } = cb.current
      if (e.key !== 'Escape' || e.defaultPrevented || o.escape === false || o.keep) return
      close()
    }
    document.addEventListener('click', down, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('click', down, true)
      document.removeEventListener('keydown', key)
    }
  }, [open, ref])
}
