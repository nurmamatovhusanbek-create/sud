'use client'

/**
 * «Umumiy raqiblar» under the watch list: the companies that stand on the other side of the cases of SEVERAL of our companies (or keep coming back against one),
 * from the parties the app found in the published orders. Closed until opened; reads the local database only.
 */

import { useState } from 'react'
import { useSharedOpponents } from '@/hooks/use-shared-opponents'

const cell = { padding: '7px 10px 7px 0', fontSize: 13, verticalAlign: 'top' } as const
const num = { ...cell, textAlign: 'right', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' } as const

export function SharedOpponentsCard() {
  const [open, setOpen] = useState(false)
  const { data, error, loading } = useSharedOpponents(open)
  return (
    <div className="p-card" style={{ marginTop: 18 }}>
      <button type="button" className="btn btn-outline btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Umumiy raqiblarni yopish' : 'Umumiy raqiblar: bir necha kompaniyaga qarshi chiqqanlar'}
      </button>
      {open ? (
        <div style={{ marginTop: 16 }}>
          {loading && !data ? <span className="spinner" /> : null}
          {error ? <p className="muted">{error}</p> : null}
          {data && data.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Hozircha umumiy raqib topilmadi. Raqiblar «Tomonlar» ishi aniqlagan STIR boʻyicha topiladi: qarorlar yuklanib, tomonlar aniqlangach bu yerda koʻrinadi.
            </p>
          ) : null}
          {data && data.length > 0 ? (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={{ ...cell, textAlign: 'left', color: 'var(--text-2)', fontWeight: 500 }}>Raqib</th>
                    <th style={{ ...cell, textAlign: 'right', color: 'var(--text-2)', fontWeight: 500 }}>Ishlar</th>
                    <th style={{ ...cell, textAlign: 'right', color: 'var(--text-2)', fontWeight: 500 }}>Daʼvogar</th>
                    <th style={{ ...cell, textAlign: 'right', color: 'var(--text-2)', fontWeight: 500 }}>Javobgar</th>
                    <th style={{ ...cell, textAlign: 'left', color: 'var(--text-2)', fontWeight: 500 }}>Kimlarga qarshi</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((o) => (
                    <tr key={o.tin} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                      <td style={cell}>
                        <div style={{ fontWeight: 600 }}>{o.name}</div>
                        <div className="muted" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>STIR {o.tin}</div>
                      </td>
                      <td style={num}>{o.cases}</td>
                      <td style={num}>{o.plaintiff}</td>
                      <td style={num}>{o.defendant}</td>
                      <td style={cell}>
                        {o.companies.map((c) => (
                          <div key={c.tin}>
                            {c.name || `STIR ${c.tin}`} <span className="muted" style={{ fontFamily: 'var(--font-mono)' }}>· {c.cases} ta ish</span>
                          </div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
