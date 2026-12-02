'use client'

/**
 * «Qarorlar»: the published court orders whose case has THIS company as a party (the plaintiff, the defendant or a third party), found by the parties job
 * (Qarorlar › «Tomonlar»). It shows cases the court lists and the bills do not (the company as a DEFENDANT is in neither). Read from the local archive: no site is asked.
 * Hidden until the archive holds one. A STIR that rests on a weaker name match shows «≈».
 */

import { useState } from 'react'
import { ChevronRight, FileText } from 'lucide-react'
import { ListPagination, DEFAULT_PAGE_SIZE } from '@/components/ui-custom/list-pagination'
import { useCompanyOrders } from '@/hooks/use-company-orders'
import { PUBLIC_INSTANCE_LABEL, PUBLIC_RESULT_LABEL } from '@/core/public-orders'
import { isWeakConf, PARTY_ROLE_LABEL } from '@/core/order-parties'

const COURT_OF: Record<string, string> = { ECONOMIC: 'economic', CIVIL: 'civil', ADMINISTRATIVE: 'administrative', CRIMINAL: 'criminal' }

export function CompanyOrders({ stir }: { stir: string }) {
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(DEFAULT_PAGE_SIZE)
  const { data } = useCompanyOrders(stir, page, size)
  if (!data || data.total === 0) return null
  const open = (caseNumber: string, courtType: string) => window.dispatchEvent(new CustomEvent('sud:open-case', { detail: { caseNumber, courtType: COURT_OF[courtType] ?? 'auto' } }))

  return (
    <div className="p-card" style={{ marginTop: 16 }}>
      <div style={{ padding: '16px 18px 0' }}>
        <b style={{ fontSize: 14 }}>Sud qarorlari ({data.total})</b>
        <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-3)', marginTop: 3 }}>
          Bu kompaniya tomon boʻlgan ishlarning eʼlon qilingan qarorlari (Qarorlar › «Tomonlar» aniqlagan). Sud roʻyxati va kvitansiyalar koʻrsatmagan ishlar ham shu yerda: masalan, kompaniya javobgar boʻlgan ishlar.
        </div>
      </div>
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
