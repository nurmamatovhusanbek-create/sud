'use client'

/**
 * «Yetishmayotgan maʼlumotlar» under the watch list: per company, what the database lacks: the last refresh, a bills load that stopped half way, bills that name no case,
 * cases whose parties were never looked at, parties without a STIR. Closed until opened; reads the local database only and starts nothing: each line names the
 * button that already fixes it.
 */

import { useState } from 'react'
import { useDataGaps } from '@/hooks/use-data-gaps'
import { formatDate } from '@/core/billing-format'

const cell = { padding: '7px 10px 7px 0', fontSize: 13, verticalAlign: 'top' } as const
const num = { ...cell, textAlign: 'right', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' } as const
const head = { ...cell, color: 'var(--text-2)', fontWeight: 500 } as const
const bad = { color: 'var(--neg-text)' } as const

export function DataGapsCard() {
  const [open, setOpen] = useState(false)
  const { data, error, loading } = useDataGaps(open)
  return (
    <div className="p-card" style={{ marginTop: 18 }}>
      <button type="button" className="btn btn-outline btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Yetishmayotgan maʼlumotlarni yopish' : 'Yetishmayotgan maʼlumotlar: yangilash, toʻlovlar, tomonlar'}
      </button>
      {open ? (
        <div style={{ marginTop: 16 }}>
          {loading && !data ? <span className="spinner" /> : null}
          {error ? <p className="muted">{error}</p> : null}
          {data && data.length === 0 ? <p className="muted" style={{ margin: 0 }}>Bazada kompaniya yoʻq.</p> : null}
          {data && data.length > 0 ? (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={{ ...head, textAlign: 'left' }}>Kompaniya</th>
                    <th style={{ ...head, textAlign: 'left' }}>Yangilangan</th>
                    <th style={{ ...head, textAlign: 'right' }}>Toʻlovlar</th>
                    <th style={{ ...head, textAlign: 'right' }}>Ishsiz toʻlov</th>
                    <th style={{ ...head, textAlign: 'right' }}>Tomonlari koʻrilmagan ish</th>
                    <th style={{ ...head, textAlign: 'right' }}>STIRsiz tomon</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((g) => (
                    <tr key={g.tin} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                      <td style={cell}>
                        <div style={{ fontWeight: 600 }}>{g.name || `STIR ${g.tin}`}</div>
                        <div className="muted" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>STIR {g.tin}</div>
                      </td>
                      <td style={{ ...cell, whiteSpace: 'nowrap', ...(g.refreshedAt === 0 ? bad : {}) }}>{g.refreshedAt === 0 ? 'hech qachon' : formatDate(g.refreshedAt)}</td>
                      <td style={{ ...num, ...(g.bills > 0 && !g.billsComplete ? bad : {}) }} title={g.bills > 0 && !g.billsComplete ? 'Yuklash oxirigacha bormagan: «Toʻlovlarni yangilash»' : undefined}>
                        {g.bills}
                        {g.bills > 0 && !g.billsComplete ? ' · toʻliq emas' : ''}
                      </td>
                      <td style={num}>{g.billsWithoutCase}</td>
                      <td style={{ ...num, ...(g.casesNotLookedAt > 0 ? bad : {}) }}>
                        {g.casesNotLookedAt} / {g.cases}
                      </td>
                      <td style={{ ...num, ...(g.partiesWithoutStir > 0 ? bad : {}) }}>{g.partiesWithoutStir}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted" style={{ margin: '10px 0 0', fontSize: 12 }}>
                Qizil = qilinadigan ish bor: kompaniyani yangilash, «Toʻlovlarni yangilash», Qarorlar › «Tomonlar». Bu yerdan hech narsa oʻzi ishga tushmaydi.
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
