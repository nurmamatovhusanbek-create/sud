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
import { OfsKv, OfsLead, OfsMore } from './ofs-parts'
import { PartyJudge } from './party-judge'
import { PARTY_LANES, SECONDS_PER_CASE_PAGE, type WhyKey } from '@/core/order-parties'

const PHASE: Record<string, string> = { idle: '', running: 'ishlamoqda', stopped: 'pauzada', done: 'tugadi', error: 'xato' }
const COURT_UZ: Record<string, string> = { economic: 'iqtisodiy', civil: 'fuqarolik', administrative: 'maʼmuriy', criminal: 'jinoyat' }
/** why a company has no confirmed STIR, in the words the card shows (the rules are `whyUnconfirmed` in core/order-parties) */
const WHY_UZ: Record<WhyKey, string> = {
  elsewhere: 'Shu nom boshqa ishda STIR bilan tasdiqlangan (eng oson hal boʻladi)',
  sameName: 'Bir xil nomli bir nechta kompaniya (hududlar boʻyicha): faqat qaror matnidan ajratiladi, shunday qoldiriladi',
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

  const unconfirmedWeak = why ? why.weak.partial + why.weak.brand + why.weak.liquidated : 0
  return (
    <details ref={card} className="dw-orders-empty ofs" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>Tomonlar: kim daʼvogar, kim javobgar{st && PHASE[st.phase] ? ` · ${PHASE[st.phase]}` : ''}</summary>
      <div className="ofs-body">
        <OfsLead
          more={
            <>
              <p>
                Har bir qaror ishining raqami boʻyicha sudning ish sahifasidan daʼvogar va javobgar olinadi, kompaniyalarning STIR raqami orginfo.uz dan topiladi (nom boʻyicha: kirill yoki lotin, farqi yoʻq). STIR faqat nomi aynan shu
                kompaniyaniki boʻlsa va bitta kompaniya mos kelsa yoziladi; aks holda STIRsiz «?» bilan qoladi: taxmin qilinmaydi. Jismoniy shaxslar orginfo ga yuborilmaydi.
              </p>
              <p>
                Tezlik: ish sahifasi har 1,2 soniyada (sud ish sahifalari shu tezlikda sinalgan, bloklanmagan), orginfo har 4 soniyada; bir xil nom bir marta soʻraladi. Tugagach qidiruv oynasiga kompaniya nomi yoki STIR yozing: tomoni shu
                boʻlgan qarorlar chiqadi.
              </p>
            </>
          }
        >
          Qaror ishining daʼvogari va javobgari sud sahifasidan, kompaniyaning STIRi orginfodan olinadi. Taxmin qilinmaydi: aniq boʻlmasa «?» qoladi.
        </OfsLead>

        <div className="ofs-run">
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

        {st && st.phase !== 'idle' && (
          <div className="ofs-status ofs-status--col" role="status">
            <div className="ofs-status-line">
              <b>{st.phase === 'running' ? `Oʻqilmoqda${st.lanes > 1 ? ` (${st.lanes} yoʻl)` : ''}` : st.phase === 'stopped' ? 'Pauzada' : st.phase === 'error' ? 'Xato' : 'Tugadi'}</b>
              <span>
                {n(st.done)} / {n(st.total)} ish
              </span>
              {st.phase === 'running' ? <span className="faint">{st.etaSec > 0 ? `≈ ${span(st.etaSec)} qoldi` : 'vaqt hisoblanmoqda'}</span> : null}
              {!busy ? (
                <button className="btn btn-ghost btn-xs" style={{ marginLeft: 'auto' }} onClick={() => void job.clear()}>
                  Yopish
                </button>
              ) : null}
            </div>
            <div className="faint">
              tomonlar {n(st.parties)} · STIR bilan {n(st.withTin)} · tasdiqlanmagan {n(st.unconfirmed)}
              {st.absent ? ` · sudda sahifasi yoʻq ${n(st.absent)}` : ''}
              {st.failed ? ` · xato ${n(st.failed)}` : ''}
            </div>
            {st.note ? <div style={{ color: st.phase === 'error' ? 'var(--neg-text)' : undefined }}>{st.note}</div> : null}
          </div>
        )}

        <div className="ofs-sec">
          <div className="ofs-sec-title">Hisoblash: hech qaysi saytga soʻrov yubormaydi</div>
          <div className="ofs-tools">
            <button className="btn btn-outline" disabled={planBusy || busy} onClick={() => void countPlan(scope)} title="Bazani oʻqiydi va qancha vaqt ketishini aytadi">
              <span>{planBusy ? 'Sanalmoqda…' : 'Reja'}</span>
            </button>
            <button className="btn btn-outline" disabled={gapBusy} onClick={() => void countGap()} title="Qarorlar tomon deb koʻrsatgan, lekin kompaniya roʻyxatida yoʻq yangi ishlarni sanaydi: hech narsa qoʻshmaydi">
              <span>{gapBusy ? 'Sanalmoqda…' : 'Yangi ishlar'}</span>
            </button>
            <button className="btn btn-outline" disabled={whyBusy} onClick={() => void countWhy()} title="STIRsiz tomonlar nega aniqlanmaganini bazadagi maʼlumotdan sanaydi">
              <span>{whyBusy ? 'Sanalmoqda…' : 'Nega aniqlanmadi'}</span>
            </button>
          </div>
        </div>

        {planError ? <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>{planError}</div> : null}
        {plan && !busy && (
          <div className="ofs-result" role="status">
            {plan.cases === 0 ? (
              <div>Qilinadigan ish qolmagan.</div>
            ) : (
              <>
                <OfsKv
                  rows={[
                    ['Qilinadigan ish', n(plan.cases)],
                    ['Soʻrovsiz (bazada tayyor)', n(plan.free)],
                    ['Faqat orginfo', `${n(plan.stored)} · ${n(plan.names)} ta nom`],
                    ['Avval sud sahifasi kerak', n(plan.fetch)],
                    ['Taxminiy vaqt', `${span(plan.secondsMin)} – ${span(plan.seconds)}`],
                  ]}
                />
                <OfsMore>
                  <p>
                    Eng arzonlari birinchi bajariladi. Sud sahifasi kerak boʻlgan ishlardan koʻpi bilan {n(plan.fetchNames)} ta nom chiqadi; takrorlari bir marta qidiriladi.
                    {plan.coverage.length > 0 ? ` Eng koʻp uchraydigan nomlar birinchi qidiriladi, shuning uchun dastlabki daqiqalarda koʻp ish tayyor boʻladi: ${plan.coverage.map((c) => `${n(c.names)} ta nom (≈${span(c.seconds)}) → ${n(c.cases)} ta ish`).join(' · ')}.` : ''}
                  </p>
                  {plan.fetch > plan.cases / 3 ? (
                    <p>
                      Vaqtning katta qismi sud sahifalarini olishga ketadi ({n(plan.fetch)} ta, har biri ≈{(Math.round(SECONDS_PER_CASE_PAGE * 10) / 10).toString().replace('.', ',')} soniya). Ular bazaga saqlanadi va qayta olinmaydi: ishni istalgan paytda toʻxtatib,
                      keyin davom ettirsangiz boʻladi.
                    </p>
                  ) : null}
                </OfsMore>
              </>
            )}
          </div>
        )}
        {gapError ? <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>{gapError}</div> : null}
        {gap && (
          <div className="ofs-result" role="status">
            <div className="faint">
              {n(gap.looked)} ta ish asosida. «Yangi» = kompaniya tomon boʻlgan (STIR tasdiqlangan), lekin uning roʻyxati, topilgan ishlari va toʻlovlarida yoʻq ish. Hech narsa qoʻshilmaydi.
            </div>
            {gap.companies.length === 0 ? (
              <div>Hozircha hech bir kompaniya uchun mos ish topilmadi: avval «Tomonlar» ni ishga tushiring.</div>
            ) : (
              gap.companies.map((c) => (
                <div key={c.tin} className="ofs-item">
                  <b>{c.name || 'Nomi nomaʼlum'}</b> <span className="faint">· STIR {c.tin}</span>
                  <div>
                    qarorlarda {n(c.inOrders)} · roʻyxatda {n(c.known)} · <b>yangi {n(c.missing)}</b>
                    {c.missing > 0 ? ` (${Object.entries(c.missingByCourt).map(([k, v]) => `${COURT_UZ[k] ?? k} ${v}`).join(', ')})` : ''}
                  </div>
                  {c.partialMissing > 0 ? <div className="faint">qisman mos nom boʻyicha yana {n(c.partialMissing)}</div> : null}
                  {c.unread ? <div className="faint">ilova bu kompaniyani hali oʻqimagan: avval uni yangilang</div> : null}
                </div>
              ))
            )}
          </div>
        )}
        {whyError ? <div className="ofs-note" style={{ color: 'var(--neg-text)' }}>{whyError}</div> : null}
        {why && (
          <div className="ofs-result" role="status">
            <OfsKv
              rows={[
                ['Jami tomon', n(why.parties)],
                ['STIR tasdiqlangan', n(why.strong)],
                unconfirmedWeak > 0 && ['STIR bor, lekin kuchsiz (≈)', `${n(unconfirmedWeak)} · qisman ${n(why.weak.partial)}, brend ${n(why.weak.brand)}, tugatilgan ${n(why.weak.liquidated)}`],
                ['Jismoniy shaxs', n(why.notLooked.person)],
                why.notLooked.other > 0 && ['Orginfoga yuborilmagan', n(why.notLooked.other)],
                ['STIRsiz kompaniya', <b key="u">{n(why.unconfirmed.parties)} · {n(why.unconfirmed.names)} ta nom</b>],
              ]}
            />
            {why.reasons.length === 0 ? (
              <div>STIRsiz kompaniya yoʻq.</div>
            ) : (
              <div className="ofs-list">
                {why.reasons.map((r) => (
                  <div key={r.key}>
                    <b>{n(r.parties)}</b> ta tomon ({n(r.names)} ta nom): {WHY_UZ[r.key]}
                  </div>
                ))}
              </div>
            )}
            {why.reask.names > 0 ? <div className="faint">Keyingi yurishda qayta soʻraladigan nomlar (oxirgi javob 14 kundan eski): {n(why.reask.names)} ta nom, {n(why.reask.parties)} ta tomon.</div> : null}
            {why.top.length > 0 ? (
              <OfsMore label={`Eng koʻp uchraydigan ${why.top.length} ta STIRsiz nom`}>
                <p>Bittasi hal boʻlsa, koʻp tomon hal boʻladi:</p>
                {why.top.map((t) => (
                  <div key={`${t.name}|${t.conf}`} className="ofs-item">
                    <b>{t.name}</b>
                    <div className="faint">
                      {n(t.parties)} ta tomon, {n(t.cases)} ta ish · {WHY_UZ[t.why]}
                    </div>
                    {t.candidates.length > 0 ? <div className="faint">{t.candidates.join(' · ')}</div> : null}
                    {t.queries.length > 0 ? <div className="faint">Orginfoga yoziladigan: {t.queries.map((q) => `«${q}»`).join(' → ')}</div> : null}
                  </div>
                ))}
              </OfsMore>
            ) : null}
          </div>
        )}

        <div className="ofs-sec">
          <div className="ofs-sec-title">Aniqlanmaganlar</div>
          <div className="ofs-tools">
            <button
              className="btn btn-outline"
              disabled={recheckBusy || busy}
              onClick={() => void recheck().then((err) => err && toast.error(err))}
              title="STIRsiz (topilmagan yoki tanlanmagan) kompaniyalarni orginfodan yangi qoidalar bilan qayta qidiradi: faqat shu ishlar. Pauza bilan toʻxtatish mumkin."
            >
              <span>{recheckBusy ? 'Boshlanmoqda…' : 'Qayta tekshirish'}</span>
            </button>
          </div>
          <p className="faint ofs-cap">STIRsiz kompaniyalar orginfodan yangi qoidalar bilan qayta qidiriladi (faqat shu ishlar).</p>
        </div>
        {recheckNote ? <div className="ofs-note" role="status">{recheckNote}</div> : null}
        {stats && stats.cases + stats.absent + stats.failed > 0 && (
          <div className="ofs-result">
            <OfsKv
              rows={[
                ['Bazada: ishlar', n(stats.cases)],
                ['Tomonlar', `${n(stats.parties)} · STIR bilan ${n(stats.withTin)} · tasdiqlanmagan ${n(stats.unconfirmed)}`],
                stats.absent > 0 && ['Sudda sahifasi yoʻq', n(stats.absent)],
                stats.failed > 0 && ['Keyinroq qayta uriniladigan', n(stats.failed)],
                stats.marked > 0 && ['Qayta tekshirishga belgilangan', n(stats.marked)],
              ]}
            />
          </div>
        )}
        <PartyJudge open={open} />

        <div className="ofs-sec">
          <div className="ofs-sec-title">Sozlamalar</div>
          <div className="ofs-set">
            <span className="ofs-set-l">Orginfo yoʻllari soni</span>
            <span className="ofs-set-c">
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
          </div>
          <label className="ofs-set ofs-set--check">
            <span className="ofs-set-l">Yuklagandan keyin tomonlarni ham aniqlash</span>
            <input
              type="checkbox"
              checked={job.view?.settings.afterDownload === true}
              onChange={(e) => void job.setAfterDownload(e.target.checked).then((err) => err && toast.error(err))}
            />
          </label>
          <OfsMore>
            <p>
              <b>Yoʻllar:</b> sud sahifalarini bitta yoʻl oʻqiydi (1,2 soniyada bittadan), nomlarni shuncha yoʻl qidiradi (har biri 4 soniya dam bilan); ishchilar navbat bilan almashadi. Sayt xato bersa, yoʻl kamayadi. Keyingi boshlashda kuchga kiradi.
            </p>
            <p>
              <b>Yuklagandan keyin:</b> yuklangan qaror ishining tomonlari bazadagi maʼlumotdan darhol yoziladi (soʻrovsiz); yuklash yurishi tugagach, sayt kerak boʻlganlari oʻzi davom etadi (xuddi «Boshlash» bosilgandek, shu tezlikda).
            </p>
          </OfsMore>
        </div>
      </div>
    </details>
  )
}
