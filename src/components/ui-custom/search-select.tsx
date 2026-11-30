'use client'

/**
 * A dropdown you can SEARCH in: a button that shows the choice, and a panel with a search box and the options. For the lists that are long (the courts, the kinds of
 * dispute, the judges), where a native select means scrolling a hundred names. Typing narrows the list (apostrophes and case do not matter: «oʻ» matches «o»),
 * ↑ ↓ move, Enter chooses, Esc closes, a click outside closes. The first row is the «all» choice (value ''). Same look as `select-field` (`.ss-btn`: inset, 38 px).
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { normalizeQuery } from '@/core/search-text'

export interface SearchOption {
  value: string
  label: string
}

const MAX_SHOWN = 400

export function SearchSelect({
  value,
  onChange,
  options,
  allLabel,
  ariaLabel,
  placeholder = 'Qidirish…',
  disabled = false,
}: {
  value: string
  onChange: (value: string) => void
  options: SearchOption[]
  /** the label of the «no filter» choice (value '') */
  allLabel: string
  ariaLabel: string
  placeholder?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  const normOptions = useMemo(() => options.map((o) => ({ ...o, n: normalizeQuery(o.label) })), [options])
  const nq = normalizeQuery(q.trim())
  const found = useMemo(() => (nq ? normOptions.filter((o) => o.n.includes(nq)) : normOptions), [normOptions, nq])
  const shown = found.slice(0, MAX_SHOWN)
  const rows: SearchOption[] = nq ? shown : [{ value: '', label: allLabel }, ...shown]
  const current = options.find((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    input.current?.focus()
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  useEffect(() => setActive(0), [q, open])

  const choose = (v: string) => {
    onChange(v)
    setOpen(false)
    setQ('')
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(rows.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (rows[active]) choose(rows[active].value)
    }
  }

  return (
    <div className={`ss${open ? ' open' : ''}`} ref={box}>
      <button type="button" className="ss-btn" aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} disabled={disabled} data-empty={!current} onClick={() => setOpen((o) => !o)}>
        <span>{current ? current.label : allLabel}</span>
        <ChevronDown aria-hidden />
      </button>
      {open && (
        <div className="ss-pop" onKeyDown={onKey}>
          <label className="ss-q">
            <Search aria-hidden />
            <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} aria-label={`${ariaLabel}: qidirish`} />
          </label>
          <div className="ss-list" role="listbox" aria-label={ariaLabel}>
            {rows.map((o, i) => (
              <button type="button" role="option" aria-selected={o.value === value} key={`${o.value}|${i}`} className={`ss-opt${i === active ? ' on' : ''}${o.value === value ? ' sel' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => choose(o.value)}>
                <span>{o.label}</span>
                {o.value === value && <Check aria-hidden />}
              </button>
            ))}
            {nq && !shown.length && <div className="ss-none">Hech narsa topilmadi</div>}
            {found.length > shown.length && <div className="ss-none">…yana {found.length - shown.length} ta: qidiruvni aniqlashtiring</div>}
          </div>
          <div className="ss-count">{nq ? `${found.length} ta topildi` : `${options.length} ta`}</div>
        </div>
      )}
    </div>
  )
}
