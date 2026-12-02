'use client'

/**
 * «Qarorlar»: the published court orders whose case has THIS company as a party (the plaintiff, the defendant or a third party), found by the parties job
 * (Qarorlar › «Tomonlar»). It shows cases the court lists and the bills do not (the company as a DEFENDANT is in neither). Read from the local archive: no site is asked.
 * Hidden until the archive holds one. A STIR that rests on a weaker name match shows «≈».
 */

import { useState } from 'react'
import { ChevronRight, FileText, Pause } from 'lucide-react'
import { toast } from '@/lib/notify'
import { useBillJob } from '@/hooks/use-bill-cases'
import { ListPagination, DEFAULT_PAGE_SIZE } from '@/components/ui-custom/list-pagination'
import { useCompanyOrders, usePartyHistory } from '@/hooks/use-company-orders'
import { PUBLIC_INSTANCE_LABEL, PUBLIC_RESULT_LABEL } from '@/core/public-orders'
import { isWeakConf, PARTY_ROLE_LABEL } from '@/core/order-parties'

const COURT_OF: Record<string, string> = { ECONOMIC: 'economic', CIVIL: 'civil', ADMINISTRATIVE: 'administrative', CRIMINAL: 'criminal' }

export function CompanyOrders({ stir }: { stir: string }) {
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(DEFAULT_PAGE_SIZE)
  const { data } = useCompanyOrders(stir, page, size)
  const bj = useBillJob(stir)
  const history = usePartyHistory(stir)
  if (!data || data.total === 0) return null
  const missing = bj.state?.status.orderMissing ?? 0
  const job = bj.state?.job
  const asking = bj.running && job?.kind === 'fill'
  const ask = async () => {
    const err = await bj.start({ load: 'skip', fill: true, orders: true })
    if (err) toast.error(err)
  }
  const open = (caseNumber: string, courtType: string) => window.dispatchEvent(new CustomEvent('sud:open-case', { detail: { caseNumber, courtType: COURT_OF[courtType] ?? 'auto' } }))

  return (
    <div className="p-card" style={{ marginTop: 16 }}>
      <div style={{ padding: '16px 18px 0' }}>
        <b style={{ fontSize: 14 }}>Sud qarorlari ({data.total})</b>
        <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-3)', marginTop: 3 }}>
          Bu kompaniya tomon boʻlgan ishlarning eʼlon qilingan qarorlari (Qarorlar › «Tomonlar» aniqlagan). Sud roʻyxati va kvitansiyalar koʻrsatmagan ishlar ham shu yerda: masalan, kompaniya javobgar boʻlgan ishlar.
        </div>
      </div>
      {history && history.cases > 0 && (
        <div style={{ padding: '10px 18px 0', fontSize: 12.5, lineHeight: 1.6 }}>
          {history.roles.map((r) => (
            <div key={r.role}>
              <b>{PARTY_ROLE_LABEL[r.role]}</b> · {r.cases} ta ish
              <span className="faint">
                {' '}
                ({r.results.map((x) => `${x.result ? (PUBLIC_RESULT_LABEL[x.result] || x.result).replace(/^Daʼvo /, '') : 'qaror yoʻq'} ${x.n}`).join(' · ')})
              </span>
            </div>
          ))}
          {history.courts.length > 0 && (
            <div className="faint">Sudlar: {history.courts.map((c) => `${c.name} ${c.n}`).join(' · ')}</div>
          )}
          {history.judges.length > 0 && (
            <div className="faint">Hakimlar: {history.judges.map((c) => `${c.name} ${c.n}`).join(' · ')}</div>
          )}
        </div>
      )}
      {(missing > 0 || asking) && (
        <div className="faint" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '10px 18px 0', fontSize: 12.5 }}>
          {asking ? (
            <>
              <span>
                Qarorlardagi ishlar raqam boʻyicha olinmoqda: {job?.done ?? 0}/{job?.total ?? 0} · {job?.found ?? 0} tasi topildi. Topilganlari «Raqam boʻyicha topilgan ishlar» roʻyxatiga shu zahoti qoʻshiladi.
              </span>
              <button className="btn btn-ghost btn-xs" onClick={() => void bj.stop()}>
                <Pause />
                <span>Toʻxtatish</span>
              </button>
            </>
          ) : (
            <>
              <span>Yana {missing} ta ish qarorlarda koʻrinadi, lekin kompaniyaning sud roʻyxatida va toʻlovlarida yoʻq (masalan, javobgar boʻlgan ishlar).</span>
              <button className="btn btn-outline btn-xs" onClick={() => void ask()}>
                Ularni raqam boʻyicha olish
              </button>
            </>
          )}
        </div>
      )}
      <div className="list" style={{ marginTop: 12 }}>
        {data.items.map((o) => {
          const me = o.parties?.find((p) => p.tin === stir)
          return (
            <div className="lrow" key={o.id} data-order={o.caseNumber} onClick={() => open(o.caseNumber, o.courtType)}>
              <div className={`lead${o.state === 'saved' ? ' ink' : ''}`}>
                <FileText />
              </div>
              <div className="main-c">
                <b className="mono">{o.caseNumber}</b>
                <div className="sub">
                  {[me ? `${PARTY_ROLE_LABEL[me.role]}${isWeakConf(me.conf) ? ' ≈' : ''}` : '', PUBLIC_INSTANCE_LABEL[o.instance] || o.instance, o.court, o.category].filter(Boolean).join(' · ') || '-'}
                </div>
              </div>
              {o.result ? <span className="badge b-neu">{PUBLIC_RESULT_LABEL[o.result] || o.result}</span> : null}
              {o.state === 'saved' ? <span className="badge b-pos">Yuklangan</span> : null}
              <span className="chev">
                <ChevronRight />
              </span>
            </div>
          )
        })}
      </div>
      <ListPagination page={page} pageSize={size} total={data.total} hideWhenSinglePage onPage={setPage} onPageSize={(n) => { setSize(n); setPage(1) }} />
    </div>
  )
}
