'use client'

import { useState } from 'react'
import { toast } from '@/lib/notify'
import { usePartyJudge } from '@/hooks/use-party-judge'
import type { JudgeCompany, Unresolved } from '@/core/order-parties'

const n = (v: number): string => v.toLocaleString('fr-FR').replace(/ | /g, ' ')

/** one name: the court's spelling, what waits on it, a field for the STIR, and (after «Tekshirish») the company orginfo gives for it with the person's yes or no */
function JudgeRow({ row, check, apply }: { row: Unresolved; check: (tin: string) => Promise<{ company: JudgeCompany } | { error: string }>; apply: (fold: string, tin: string) => Promise<{ parties: number; cases: number } | { error: string }> }) {
  const [tin, setTin] = useState('')
  const [found, setFound] = useState<JudgeCompany | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const valid = /^\d{9}$/.test(tin)

  const doCheck = async (value: string) => {
    setBusy(true)
    setNote('')
    setFound(null)
    const r = await check(value)
    setBusy(false)
    if ('error' in r) setNote(r.error)
    else setFound(r.company)
  }
  const yes = async () => {
    if (!found) return
    setBusy(true)
    const r = await apply(row.fold, found.tin)
    setBusy(false)
    if ('error' in r) setNote(r.error)
    else toast.success(`${n(r.parties)} ta tomon (${n(r.cases)} ta ish) STIR ${found.tin} bilan belgilandi`)
  }
  const query = row.queries[0] ?? row.name

  return (
    <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border-subtle, var(--border))' }}>
      <div>
        <b>{row.name}</b> <span className="faint">· {n(row.parties)} ta tomon, {n(row.cases)} ta ish · {row.conf === 'ambiguous' ? 'bir nechta mos kompaniya' : 'orginfo bilmaydi'}</span>
      </div>
      {row.candidates.length > 0 ? (
        <div className="faint" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
          {row.candidates.map((c) => {
            const t = /^(\d{9})\b/.exec(c)?.[1]
            return t ? (
              <button key={c} className="btn btn-ghost btn-xs" onClick={() => { setTin(t); void doCheck(t) }} title="Shu STIRni tekshirish">
                {c}
              </button>
            ) : null
          })}
        </div>
      ) : null}
      <div className="faint" style={{ marginTop: 4 }}>
        Orginfoga yoziladigan: {row.queries.map((x) => `«${x}»`).join(' → ')} ·{' '}
        <a href={`https://orginfo.uz/uz/search/organizations/?q=${encodeURIComponent(query)}`} target="_blank" rel="noopener noreferrer">
          orginfoda ochish
        </a>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
        <span className="f-search" style={{ maxWidth: 190 }}>
          <input
            inputMode="numeric"
            maxLength={9}
            placeholder="STIR (9 raqam)"
            value={tin}
            aria-label={`${row.name} uchun STIR`}
            onChange={(e) => { setTin(e.target.value.replace(/\D/g, '')); setFound(null); setNote('') }}
            onKeyDown={(e) => { if (e.key === 'Enter' && valid) void doCheck(tin) }}
          />
        </span>
        <button className="btn btn-outline btn-sm" disabled={!valid || busy} onClick={() => void doCheck(tin)}>
          {busy && !found ? 'Tekshirilmoqda…' : 'Tekshirish'}
        </button>
      </div>
      {note ? <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>{note}</div> : null}
      {found ? (
        <div className="ofs-note" role="status">
          <div>
            Orginfoda: <b>{found.name}</b> · STIR {found.tin}
            {found.status ? ` · ${found.status}` : ''}
          </div>
          {found.address ? <div className="faint">{found.address}</div> : null}
          {found.registered || found.director ? <div className="faint">{[found.registered && `roʻyxatdan oʻtgan ${found.registered}`, found.director && `rahbar ${found.director}`].filter(Boolean).join(' · ')}</div> : null}
          <div style={{ marginTop: 6 }}>Bu «{row.name}» kompaniyasimi? «Ha» bosilsa, shu nomdagi barcha {n(row.parties)} ta tomonga ({n(row.cases)} ta ish) STIR {found.tin} yoziladi.</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void yes()}>
              {busy ? 'Yozilmoqda…' : 'Ha, shu kompaniya'}
            </button>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setFound(null)}>
              Yoʻq
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** «Qoʻlda tasdiqlash»: the names the matching could not settle; the person types the STIR, sees the company, confirms, and the STIR is signed on every case of that name */
export function PartyJudge({ open }: { open: boolean }) {
  const [shown, setShown] = useState(false)
  const j = usePartyJudge(open && shown)
  return (
    <details className="ofs-hint" open={shown} onToggle={(e) => setShown((e.currentTarget as HTMLDetailsElement).open)} style={{ marginTop: 8 }}>
      <summary>Qoʻlda tasdiqlash: STIRni oʻzingiz yozing{j.total > 0 ? ` · ${n(j.total)} ta nom` : ''}</summary>
      <div className="faint" style={{ marginTop: 4 }}>
        Avtomatik topilmagan kompaniyalar, eng koʻp uchraydigani birinchi. STIRni yozib «Tekshirish» ni bossangiz, ilova orginfodan shu kompaniyani olib koʻrsatadi; «Ha» desangiz, shu nomdagi hamma ishlarga STIR yoziladi va nom eslab qolinadi.
      </div>
      <span className="f-search" style={{ marginTop: 6, maxWidth: 320 }}>
        <input placeholder="Nom boʻyicha qidirish…" value={j.q} onChange={(e) => j.setQ(e.target.value)} aria-label="Nomlar ichidan qidirish" />
      </span>
      {j.error ? <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>{j.error}</div> : null}
      {j.rows.length === 0 && !j.busy && !j.error ? <div className="ofs-note">{j.q ? 'Bunday nom topilmadi.' : 'Hal qilinmagan nom yoʻq.'}</div> : null}
      {j.rows.map((r) => (
        <JudgeRow key={r.fold} row={r} check={j.check} apply={j.apply} />
      ))}
      {j.total > j.page ? (
        <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
          <button className="btn btn-outline btn-xs" disabled={j.offset === 0 || j.busy} onClick={() => j.setOffset(Math.max(0, j.offset - j.page))}>
            Oldingi
          </button>
          <span className="faint">
            {n(j.offset + 1)}–{n(Math.min(j.total, j.offset + j.page))} / {n(j.total)}
          </span>
          <button className="btn btn-outline btn-xs" disabled={j.offset + j.page >= j.total || j.busy} onClick={() => j.setOffset(j.offset + j.page)}>
            Keyingi
          </button>
        </div>
      ) : null}
    </details>
  )
}
