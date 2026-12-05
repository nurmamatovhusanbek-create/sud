'use client'

/**
 * Qarorlar › «Tomonlar»: who the plaintiff and the defendant of each order's case are, and each company's STIR. Court case page → orginfo (docs/orders.md › «Tomonlar»).
 * A click starts it (nothing starts by itself); «Pauza» stops at once and starting again goes on from the next case. The card only asks the server while it is open.
 */

import { useRef, useState } from 'react'
import { useDismiss } from '@/hooks/use-dismiss'
import { Pause, Play } from 'lucide-react'
import { SelectField } from '@/components/ui-custom/select-field'
import { toast } from '@/lib/notify'
import { usePartiesJob } from '@/hooks/use-parties-job'
import { PartyJudge } from './party-judge'
import { PARTY_LANES, SECONDS_PER_CASE_PAGE, type WhyKey } from '@/core/order-parties'

const PHASE: Record<string, string> = { idle: '', running: 'ishlamoqda', stopped: 'pauzada', done: 'tugadi', error: 'xato' }
const COURT_UZ: Record<string, string> = { economic: 'iqtisodiy', civil: 'fuqarolik', administrative: 'maʼmuriy', criminal: 'jinoyat' }
/** why a company has no confirmed STIR, in the words the card shows (the rules are `whyUnconfirmed` in core/order-parties) */
const WHY_UZ: Record<WhyKey, string> = {
  elsewhere: 'Shu nom boshqa ishda STIR bilan tasdiqlangan (eng oson hal boʻladi)',
  ambiguous2: 'Orginfo 2 ta mos kompaniya topdi, hech biri tanlanmadi',
  ambiguousMany: 'Orginfo 3 va undan koʻp mos kompaniya topdi',
  noMatch: 'Orginfo bunday nomni bilmaydi (nomi oʻzgargan, tugatilgan yoki boshqacha yozilgan boʻlishi mumkin)',
  short: 'Nomi juda qisqa yoki umumiy: qidiruvga ishonib boʻlmaydi',
  other: 'Davlat organi, filial va shu kabilar: roʻyxatda shu nom bilan boʻlmasligi mumkin',
  unknown: 'Boshqa sabab',
}
const n = (v: number): string => v.toLocaleString('fr-FR').replace(/ | /g, ' ')
const span = (sec: number): string => (sec < 90 * 60 ? `${Math.max(1, Math.round(sec / 60))} daqiqa` : `${Math.round(sec / 360) / 10} soat`)

export function OrderParties({ onChanged }: { onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<'downloaded' | 'all'>('downloaded')
  const job = usePartiesJob(open, () => onChanged())
  const { gap, gapBusy, gapError, countGap, recheck, recheckBusy, recheckNote, why, whyBusy, whyError, countWhy, plan, planBusy, planError, countPlan } = job
  const st = job.view?.state
  const stats = job.view?.stats
  const busy = !!job.running
  const card = useRef<HTMLDetailsElement>(null)
  // a press elsewhere closes the card, unless a run is going (its progress must stay in view)
  useDismiss(open, card, () => setOpen(false), { keep: busy, ignoreDialogs: true })

  const go = async () => {
    const err = await job.start(scope)
    if (err) toast.error(err)
  }

  return (
    <details ref={card} className="dw-orders-empty ofs" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>Tomonlar: kim daʼvogar, kim javobgar{st && PHASE[st.phase] ? ` · ${PHASE[st.phase]}` : ''}</summary>
      <div className="ofs-body">
        <p className="faint ofs-hint">
          Har bir qaror ishining raqami boʻyicha sudning ish sahifasidan daʼvogar va javobgar olinadi, kompaniyalarning STIR raqami orginfo.uz dan topiladi (nom boʻyicha: kirill yoki lotin, farqi yoʻq). STIR faqat nomi aynan
          shu kompaniyaniki boʻlsa va bitta kompaniya mos kelsa yoziladi; aks holda STIRsiz «?» bilan qoladi: taxmin qilinmaydi. Jismoniy shaxslar orginfo ga yuborilmaydi. Tezlik: ish sahifasi har 1,2 soniyada (sud ish sahifalari shu tezlikda sinalgan, bloklanmagan), orginfo har 4 soniyada;
          bir xil nom bir marta soʻraladi. Tugagach qidiruv oynasiga kompaniya nomi yoki STIR yozing: tomoni shu boʻlgan qarorlar chiqadi.
        </p>
        <div className="ofs-actions">
          {busy ? (
            <button className="btn btn-outline" onClick={() => void job.stop()} title="Darhol toʻxtaydi; qilingani saqlanadi, qayta boshlasangiz keyingi ishdan davom etadi">
              <Pause />
              <span>Pauza</span>
            </button>
          ) : (
            <>
              <SelectField value={scope} onChange={(v) => setScope(v as 'downloaded' | 'all')} ariaLabel="Qaysi qarorlar">
                <option value="downloaded">Yuklangan qarorlar</option>
                <option value="all">Hamma qarorlar (yuklanmaganlari ham)</option>
              </SelectField>
              <button className="btn btn-primary" onClick={() => void go()}>
                <Play />
                <span>{st && (st.phase === 'stopped' || st.phase === 'error') ? 'Davom ettirish' : 'Boshlash'}</span>
              </button>
            </>
          )}
        </div>
        <div className="ofs-actions">
          <button className="btn btn-outline" disabled={planBusy || busy} onClick={() => void countPlan(scope)} title="Faqat sanaydi: bazani oʻqiydi, hech qaysi saytga soʻrov yubormaydi">
            <span>{planBusy ? 'Sanalmoqda…' : 'Reja: qancha vaqt ketadi'}</span>
          </button>
        </div>
        {planError ? <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>{planError}</div> : null}
        {plan && !busy && (
          <div className="ofs-note" role="status">
            {plan.cases === 0 ? (
              'Qilinadigan ish qolmagan.'
            ) : (
              <>
                {n(plan.cases)} ta ish: soʻrovsiz {n(plan.free)} (sud sahifasi bazada, hamma tomon aniq) · faqat orginfo {n(plan.stored)} ({n(plan.names)} ta har xil nom) · avval sud sahifasi kerak {n(plan.fetch)} (ulardan chiqadigan nomlar: koʻpi bilan {n(plan.fetchNames)} ta, takrorlari bir marta qidiriladi){' '}
                · <b>{span(plan.secondsMin)} dan {span(plan.seconds)} gacha</b>. Eng arzonlari birinchi bajariladi.
                {plan.coverage.length > 0 ? (
                  <div className="faint">
                    Eng koʻp uchraydigan nomlar birinchi qidiriladi, shuning uchun dastlabki daqiqalarda koʻp ish tayyor boʻladi:{' '}
                    {plan.coverage.map((c) => `${n(c.names)} ta nom (≈${span(c.seconds)}) → ${n(c.cases)} ta ish`).join(' · ')}.
                  </div>
                ) : null}
                {plan.fetch > plan.cases / 3 ? (
                  <div className="faint">
                    Vaqtning katta qismi sud sahifalarini olishga ketadi ({n(plan.fetch)} ta, har biri ≈{(Math.round(SECONDS_PER_CASE_PAGE * 10) / 10).toString().replace('.', ',')} soniya). Ular bazaga saqlanadi va qayta olinmaydi, shuning uchun ishni istalgan paytda toʻxtatib, keyin davom ettirsangiz boʻladi: qilingani yoʻqolmaydi.
                  </div>
                ) : null}
              </>
            )}
          </div>
        )}
        <label className="faint ofs-hint" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ width: 120 }}>
            <SelectField
              size="sm"
              ariaLabel="orginfo yoʻllari"
              value={String(job.view?.settings.lanes ?? PARTY_LANES.default)}
              onChange={(v) => void job.setLanes(Number(v)).then((err) => err && toast.error(err))}
            >
              {Array.from({ length: PARTY_LANES.max }, (_, i) => i + 1).map((k) => (
                <option key={k} value={k}>
                  {k} ta yoʻl
                </option>
              ))}
            </SelectField>
          </span>
          <span>
            Orginfo qidiruvi bir vaqtda nechta yoʻldan: sud sahifalarini bitta yoʻl oʻqiydi (1,2 soniyada bittadan), nomlarni shuncha yoʻl qidiradi (har biri 4 soniya dam bilan); ishchilar navbat bilan almashadi. Sayt xato bersa, yoʻl kamayadi. Keyingi boshlashda kuchga kiradi.
          </span>
        </label>
        <label className="faint ofs-hint" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={job.view?.settings.afterDownload === true}
            onChange={(e) => void job.setAfterDownload(e.target.checked).then((err) => err && toast.error(err))}
            style={{ marginTop: 3 }}
          />
          <span>
            Yuklagandan keyin tomonlarni ham aniqlash: yuklangan qaror ishining tomonlari bazadagi maʼlumotdan darhol yoziladi (soʻrovsiz); yuklash yurishi tugagach, sayt kerak boʻlganlari oʻzi davom etadi (xuddi «Boshlash» bosilgandek, shu tezlikda).
          </span>
        </label>
        {st && st.phase !== 'idle' && (
          <div className="ofs-note" role="status">
            {st.phase === 'running' ? `Oʻqilmoqda${st.lanes > 1 ? ` (${st.lanes} yoʻl)` : ''}` : st.phase === 'stopped' ? 'Pauzada' : st.phase === 'error' ? 'Xato' : 'Tugadi'}: {n(st.done)} / {n(st.total)} ish
            {st.phase === 'running' ? (st.etaSec > 0 ? ` · hozirgi tezlikda ≈ ${span(st.etaSec)} qoldi` : ' · vaqt hisoblanmoqda') : ''} · tomonlar {n(st.parties)} · STIR bilan {n(st.withTin)} · tasdiqlanmagan {n(st.unconfirmed)}
            {st.absent ? ` · sudda sahifasi yoʻq ${n(st.absent)}` : ''}
            {st.failed ? ` · xato ${n(st.failed)}` : ''}
            {st.note ? <div style={{ color: st.phase === 'error' ? 'var(--neg-text)' : undefined }}>{st.note}</div> : null}
            {!busy ? (
              <button className="btn btn-ghost btn-xs" style={{ marginLeft: 8 }} onClick={() => void job.clear()}>
                Yopish
              </button>
            ) : null}
          </div>
        )}
        {stats && stats.cases + stats.absent + stats.failed > 0 && (
          <div className="faint ofs-note">
            Bazada: {n(stats.cases)} ta ishning tomonlari ({n(stats.parties)} ta tomon, shundan {n(stats.withTin)} tasida STIR, {n(stats.unconfirmed)} tasi tasdiqlanmagan)
            {stats.absent ? ` · sudda sahifasi yoʻq: ${n(stats.absent)}` : ''}
            {stats.failed ? ` · keyinroq qayta uriniladigan: ${n(stats.failed)}` : ''}
            {stats.marked ? ` · qayta tekshirishga belgilangan: ${n(stats.marked)}` : ''}
          </div>
        )}
        <div className="ofs-actions">
          <button className="btn btn-outline" disabled={gapBusy} onClick={() => void countGap()} title="Faqat sanaydi: hech narsa qoʻshmaydi va hech qaysi saytga soʻrov yubormaydi">
            <span>{gapBusy ? 'Sanalmoqda…' : 'Kompaniyalar boʻyicha: qarorlar koʻrsatgan yangi ishlar'}</span>
          </button>
        </div>
        <div className="ofs-actions">
          <button
            className="btn btn-outline"
            disabled={recheckBusy || busy}
            onClick={() => void recheck().then((err) => err && toast.error(err))}
            title="STIRsiz (topilmagan yoki tanlanmagan) kompaniyalarni orginfodan yangi qoidalar bilan qayta qidiradi: faqat shu ishlar. Pauza bilan toʻxtatish mumkin."
          >
            <span>{recheckBusy ? 'Boshlanmoqda…' : 'Aniqlanmaganlarni qayta tekshirish'}</span>
          </button>
          <button className="btn btn-outline" disabled={whyBusy} onClick={() => void countWhy()} title="Faqat sanaydi: bazadagi maʼlumotdan, hech qaysi saytga soʻrov yubormaydi">
            <span>{whyBusy ? 'Sanalmoqda…' : 'Nega aniqlanmadi: STIRsiz tomonlar sababi'}</span>
          </button>
        </div>
        {recheckNote ? <div className="ofs-note" role="status">{recheckNote}</div> : null}
        <PartyJudge open={open} />
        {whyError ? <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>{whyError}</div> : null}
        {why && (
          <div className="ofs-note" role="status">
            <div>
              Jami {n(why.parties)} ta tomon: STIR tasdiqlangan {n(why.strong)} · STIR bor, lekin kuchsiz (≈) {n(why.weak.partial + why.weak.brand + why.weak.liquidated)}
              {why.weak.partial + why.weak.brand + why.weak.liquidated > 0 ? ` (qisman ${n(why.weak.partial)}, brend ${n(why.weak.brand)}, tugatilgan ${n(why.weak.liquidated)})` : ''} · jismoniy shaxs {n(why.notLooked.person)}
              {why.notLooked.other > 0 ? ` · orginfoga yuborilmagan ${n(why.notLooked.other)}` : ''} · <b>STIRsiz kompaniya {n(why.unconfirmed.parties)}</b> ({n(why.unconfirmed.names)} ta nom)
            </div>
            {why.reasons.length === 0 ? (
              <div style={{ marginTop: 6 }}>STIRsiz kompaniya yoʻq.</div>
            ) : (
              <div style={{ marginTop: 6 }}>
                {why.reasons.map((r) => (
                  <div key={r.key}>
                    <b>{n(r.parties)}</b> ta tomon ({n(r.names)} ta nom): {WHY_UZ[r.key]}
                  </div>
                ))}
              </div>
            )}
            {why.reask.names > 0 ? <div className="faint" style={{ marginTop: 6 }}>Keyingi yurishda qayta soʻraladigan nomlar (oxirgi javob 14 kundan eski): {n(why.reask.names)} ta nom, {n(why.reask.parties)} ta tomon.</div> : null}
            {why.top.length > 0 ? (
              <div style={{ marginTop: 6 }}>
                <div className="faint">Eng koʻp uchraydigan STIRsiz nomlar (bittasi hal boʻlsa, koʻp tomon hal boʻladi):</div>
                {why.top.map((t) => (
                  <div key={`${t.name}|${t.conf}`}>
                    {n(t.parties)} ta tomon, {n(t.cases)} ta ish · <b>{t.name}</b> · <span className="faint">{WHY_UZ[t.why]}</span>
                    {t.candidates.length > 0 ? <div className="faint">{t.candidates.join(' · ')}</div> : null}
                    {t.queries.length > 0 ? <div className="faint">Orginfoga yoziladigan: {t.queries.map((q) => `«${q}»`).join(' → ')}</div> : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        )}
        {gapError ? <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>{gapError}</div> : null}
        {gap && (
          <div className="ofs-note" role="status">
            <div className="faint">
              {n(gap.looked)} ta ish koʻrib chiqilgan asosida. «Yangi» = kompaniya tomon boʻlgan (STIR tasdiqlangan), lekin kompaniyaning roʻyxati, topilgan ishlari va toʻlovlarida yoʻq ish. Hech narsa qoʻshilmaydi.
            </div>
            {gap.companies.length === 0 ? (
              <div>Hozircha hech bir kompaniya uchun mos ish topilmadi: avval «Tomonlar» ni ishga tushiring.</div>
            ) : (
              gap.companies.map((c) => (
                <div key={c.tin} style={{ marginTop: 6 }}>
                  <b>{c.name || 'Nomi nomaʼlum'}</b> · STIR {c.tin}: qarorlarda {n(c.inOrders)} ta ish · roʻyxatda bor {n(c.known)} · <b>yangi {n(c.missing)}</b>
                  {c.missing > 0 ? ` (${Object.entries(c.missingByCourt).map(([k, v]) => `${COURT_UZ[k] ?? k} ${v}`).join(', ')})` : ''}
                  {c.partialMissing > 0 ? <span className="faint"> · qisman mos nom boʻyicha yana {n(c.partialMissing)}</span> : null}
                  {c.unread ? <span className="faint"> · ilova bu kompaniyani hali oʻqimagan (roʻyxat, topilgan ish, toʻlov yoʻq): avval uni yangilang</span> : null}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </details>
  )
}
