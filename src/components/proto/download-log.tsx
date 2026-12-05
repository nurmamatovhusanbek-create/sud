import type { DownloadLogLine } from '@/core/public-orders'

const clock = (ms: number): string => new Date(ms).toLocaleTimeString('uz', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** the run's own words, newest last: why it waited, what failed, why it stopped (kept on the server, so a person who looked away still finds them) */
export function DownloadLog({ lines, open = false }: { lines: readonly DownloadLogLine[]; open?: boolean }) {
  if (!lines.length) return null
  return (
    <details className="ofs-more" open={open}>
      <summary>Jurnal · {lines.length} ta yozuv</summary>
      <div className="ofs-more-body mono" style={{ maxHeight: 220, overflowY: 'auto', fontSize: 12 }}>
        {lines.map((l, i) => (
          <div key={`${l.at}-${i}`}>
            <span className="faint">{clock(l.at)}</span> {l.text}
          </div>
        ))}
      </div>
    </details>
  )
}
