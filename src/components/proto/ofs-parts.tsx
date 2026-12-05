import type { ReactNode } from 'react'

/**
 * The small parts the three Qarorlar cards share (filter search, download schedule, parties): ONE short lead line, the long explanation folded under «Batafsil», and a result shown as
 * label/figure rows instead of a paragraph. Styles: `.ofs-*` in prototype.css.
 */

/** the one or two lines that say what the card does; the full explanation goes in `more` */
export function OfsLead({ children, more }: { children: ReactNode; more?: ReactNode }) {
  return (
    <div className="ofs-intro">
      <p className="ofs-lead">{children}</p>
      {more ? <OfsMore>{more}</OfsMore> : null}
    </div>
  )
}

/** a folded explanation: nothing is lost, it just does not take the card's first screen */
export function OfsMore({ children, label = 'Batafsil' }: { children: ReactNode; label?: string }) {
  return (
    <details className="ofs-more">
      <summary>{label}</summary>
      <div className="ofs-more-body">{children}</div>
    </details>
  )
}

/** label / figure rows (a result): the label wraps at the left, the figure stays on one line at the right */
export function OfsKv({ rows }: { rows: Array<[string, ReactNode] | null | false> }) {
  return (
    <dl className="ofs-kv">
      {rows.map((r) =>
        r ? (
          <div key={r[0]} className="ofs-kv-row">
            <dt>{r[0]}</dt>
            <dd>{r[1]}</dd>
          </div>
        ) : null,
      )}
    </dl>
  )
}
