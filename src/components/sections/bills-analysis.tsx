'use client'

/**
 * «Tahlil» under the bills' figures: what the stored bills say beyond the totals: month by month, how old the overdue ones are, where the money went (courts, kinds of
 * payment) and who the payers are with what each still owes. Closed until opened; reads the local database only.
 */

import { useState } from 'react'
import { useBillsAnalysis } from '@/hooks/use-bills-analysis'
import { formatSum } from '@/core/billing-format'
import type { BillsAnalysis } from '@/lib/bills-analysis-type'

const monthLabel = (yymm: number): string => `20${String(Math.floor(yymm / 100)).padStart(2, '0')}-${String(yymm % 100).padStart(2, '0')}`

/** a thin bar, as long as `value` is against `max` (ink; the number beside it says the rest) */
function Meter({ value, max }: { value: number; max: number }) {
  const w = max > 0 ? Math.max(value > 0 ? 2 : 0, Math.round((value / max) * 100)) : 0
  return (
    <span aria-hidden style={{ display: 'block', height: 6, borderRadius: 3, background: 'var(--surface-inset)' }}>
      <span style={{ display: 'block', height: '100%', width: `${w}%`, borderRadius: 3, background: 'var(--accent)' }} />
    </span>
  )
}

const cell = { padding: '6px 10px 6px 0', fontSize: 13, verticalAlign: 'middle', whiteSpace: 'nowrap' } as const
const head = { ...cell, color: 'var(--text-2)', fontWeight: 500, textAlign: 'left' } as const
const num = { ...cell, textAlign: 'right', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' } as const

function Block({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section style={{ minWidth: 0, overflowX: 'auto' }}>
      <h4 style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 600 }}>{title}</h4>
      {note ? <p className="muted" style={{ margin: '0 0 6px', fontSize: 12 }}>{note}</p> : null}
      {children}
    </section>
  )
}

function Body({ a }: { a: BillsAnalysis }) {
  const maxMonth = Math.max(0, ...a.months.map((m) => m.amount))
  const maxAge = Math.max(0, ...a.aging.map((b) => b.owed))
  const owedTotal = a.aging.reduce((s, b) => s + b.owed, 0)
  const maxCourt = Math.max(0, ...a.courts.map((c) => c.amount))
  const maxCat = Math.max(0, ...a.categories.map((c) => c.amount))
  return (
    <div style={{ display: 'grid', gap: 20, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 440px), 1fr))' }}>
      <Block title="Oylar boʻyicha" note={`soʻnggi ${a.months.length} oy: berilgan va toʻlangan summa`}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            {a.months.slice().reverse().slice(0, 12).map((m) => (
              <tr key={m.yymm}>
                <td style={{ ...cell, fontFamily: 'var(--font-mono)' }}>{monthLabel(m.yymm)}</td>
                <td style={{ ...cell, width: 90 }}><Meter value={m.amount} max={maxMonth} /></td>
                <td style={num}>{formatSum(m.amount)}</td>
                <td style={{ ...num, color: 'var(--text-2)' }}>{formatSum(m.paid)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Block>

      <Block title="Muddati oʻtganlar yoshi" note={owedTotal > 0 ? `berilgan sanadan boshlab; jami qarz ${formatSum(owedTotal)}` : 'Muddati oʻtgan kvitansiya yoʻq'}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            {a.aging.map((b) => (
              <tr key={b.label}>
                <td style={cell}>{b.label}</td>
                <td style={{ ...cell, width: 90 }}><Meter value={b.owed} max={maxAge} /></td>
                <td style={num}>{b.count} ta</td>
                <td style={{ ...num, color: b.owed > 0 ? 'var(--neg-text)' : 'var(--text-2)' }}>{formatSum(b.owed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Block>

      <Block title="Sudlar">
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            {a.courts.map((c) => (
              <tr key={c.court}>
                <td style={{ ...cell, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.court}>{c.court}</td>
                <td style={{ ...cell, width: 90 }}><Meter value={c.amount} max={maxCourt} /></td>
                <td style={num}>{c.count} ta</td>
                <td style={num}>{formatSum(c.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Block>

      <Block title="Toʻlov turlari">
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            {a.categories.map((c) => (
              <tr key={c.cat}>
                <td style={{ ...cell, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.cat}>{c.cat}</td>
                <td style={{ ...cell, width: 90 }}><Meter value={c.amount} max={maxCat} /></td>
                <td style={num}>{c.count} ta</td>
                <td style={num}>{formatSum(c.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Block>

      <Block title="Toʻlovchilar" note="eng koʻp qarzdori birinchi">
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={head}>Toʻlovchi</th>
              <th style={{ ...head, textAlign: 'right' }}>Soni</th>
              <th style={{ ...head, textAlign: 'right' }}>Muddati oʻtgan</th>
              <th style={{ ...head, textAlign: 'right' }}>Qarz</th>
            </tr>
          </thead>
          <tbody>
            {a.payers.map((p) => (
              <tr key={`${p.payerTin}|${p.payer}`}>
                <td style={{ ...cell, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.payerTin ? `${p.payer} · STIR ${p.payerTin}` : p.payer}>{p.payer || p.payerTin}</td>
                <td style={num}>{p.count}</td>
                <td style={num}>{p.overdue}</td>
                <td style={{ ...num, color: p.owed > 0 ? 'var(--neg-text)' : 'var(--text-2)' }}>{formatSum(p.owed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Block>
    </div>
  )
}

export function BillsAnalysisCard({ stir, version }: { stir: string; version: number }) {
  const [open, setOpen] = useState(false)
  const { data, error, loading } = useBillsAnalysis(stir, open, version)
  return (
    <div className="p-card" style={{ marginBottom: 18 }}>
      <button type="button" className="btn btn-outline btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Tahlilni yopish' : 'Tahlil: oylar, qarz yoshi, sudlar, toʻlovchilar'}
      </button>
      {open ? (
        <div style={{ marginTop: 16 }}>
          {loading && !data ? <span className="spinner" /> : null}
          {error ? <p className="muted">{error}</p> : null}
          {data ? <Body a={data} /> : null}
        </div>
      ) : null}
    </div>
  )
}
