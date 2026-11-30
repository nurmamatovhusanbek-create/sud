'use client'

/**
 * Settings › Maʼlumotlar bazasi: FIRST what the app keeps on this computer as a whole (the orders archive is files, not the database), with what each part is and what to do
 * about it; then what `sud.db` holds (bills, found cases, case details), its size, a copy to DOWNLOAD (never copied to another
 * folder by the app), compacting, and forgetting one company. Nothing here asks a site for anything.
 */

import { Database, Download, Minimize2, Trash2 } from 'lucide-react'
import { sizeText as mb, useDataMap, useDbAdmin } from '@/hooks/use-db-admin'

const fmtInt = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0')
const COURT: Record<string, string> = { economic: 'Iqtisodiy', civil: 'Fuqarolik', administrative: 'Maʼmuriy', criminal: 'Jinoyat' }

const p2 = (n: number): string => String(n).padStart(2, '0')
const dmy = (iso: string | null): string => {
  const t = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(t)) return 'hali yoʻq'
  const d = new Date(t)
  return `${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

/** one part of what the app keeps: its name and size, what it is, where it lives, what it holds now, and what (if anything) to do */
function Part({ title, size, what, where, holds, todo }: { title: string; size?: string; what: string; where: string; holds: string[]; todo: string }) {
  return (
    <div style={{ padding: '12px 0', borderTop: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'baseline' }}>
        <b>{title}</b>
        {size && <span className="mono" style={{ fontSize: 12.5 }}>{size}</span>}
      </div>
      <div className="mono" style={{ fontSize: 13, margin: '4px 0' }}>{holds.join(' · ')}</div>
      <div className="faint" style={{ fontSize: 12.5, lineHeight: 1.5 }}>{what}</div>
      <div className="faint" style={{ fontSize: 12, margin: '3px 0' }}>Qayerda: <span className="mono">{where}</span></div>
      <div style={{ fontSize: 12.5, lineHeight: 1.5 }}><b>Nima qilish: </b>{todo}</div>
    </div>
  )
}

function DataMapCard() {
  const m = useDataMap()
  if (!m) return null
  const o = m.orders
  const s = m.sqlite
  const f = m.files
  const tg = m.telegram
  return (
    <div className="p-card rise-c">
      <div className="card-h">
        <div className="ico"><Database /></div>
        <div className="h">Kompyuterdagi maʼlumotlar: nima qayerda</div>
      </div>
      <p className="faint" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '2px 0 4px' }}>
        Ilova hamma narsani shu kompyuterda <span className="mono">~/.sud-tizimi</span> papkasida saqlaydi. U bitta fayl emas: qarorlar arxivi alohida fayllarda turadi, shuning uchun
        pastdagi «Maʼlumotlar bazasi» kartasida koʻrinmaydi (u faqat toʻlovlar va ishlarni sanaydi). Bu yerda hammasi birga.
      </p>
      <Part
        title="Qarorlar arxivi"
        size={mb(o.pdfBytes)}
        holds={[`${fmtInt(o.records)} qaror yozuvi`, `${fmtInt(o.pdfs)} PDF fayl`, `${fmtInt(o.checkedCases)} ish tekshirilgan`, ...(o.hidden ? [`${fmtInt(o.hidden)} tozalangan`] : []), ...(o.purged ? [`${fmtInt(o.purged)} olib tashlangan`] : [])]}
        what="public.sud.uz dagi eʼlon qilingan qarorlar: yozuvlari (ish raqami, sud, instansiya) va yuklab olingan PDF fayllari. «Yuklangan» va «Yuklanmagan» sonlari shu yerdan olinadi. Yozuvlarning himoyalangan ikkinchi nusxasi ham bor; PDF fayllar Telegram zaxirasiga kiradi."
        where={o.dir}
        todo={`Odatda hech narsa. Papkani oʻchirib yubormang. Qarorlarni Qarorlar sahifasida boshqarasiz (tozalash, butunlay oʻchirish, yuklash).${o.mirror ? ` Yozuvlar nusxasi: ${dmy(o.mirror.lastAt)} da yangilangan.` : ''}`}
      />
      <Part
        title="Maʼlumotlar bazasi (sud.db)"
        size={mb(s.bytes - s.captchaBytes > 0 ? s.bytes - s.captchaBytes : s.bytes)}
        holds={[`${fmtInt(s.bills)} toʻlov`, `${fmtInt(s.cases)} topilgan ish`, `${fmtInt(s.details)} ish tafsiloti`]}
        what="Kompaniyalarni qidirganingizda toʻldiriladi: toʻlovlar, ular orqali topilgan ishlar va ish tafsilotlari. Faqat siz qidirgan kompaniyalar kiradi, shuning uchun u qarorlar arxividan kichik boʻlishi normal."
        where={s.path}
        todo="Har bir necha haftada pastdagi «Bazani yuklab olish» bilan nusxa oling va boshqa diskka saqlang. Telegram zaxirasi qoʻshimcha, uning oʻrnini bosmaydi."
      />
      <Part
        title="Captcha xotirasi (sud.db ichida)"
        size={mb(s.captchaBytes)}
        holds={[`${fmtInt(s.captchaPictures)} rasm javobi bilan`]}
        what="Sayt qabul qilgan captcha rasmlari va javoblari: mahalliy modelni keyin yaxshilash uchun. 4 000 tagacha saqlanadi, eskilari oʻzi chiqib ketadi."
        where={s.path}
        todo={`Hech narsa.${s.captchaBytes * 2 > s.bytes ? ' Baza fayli hajmining koʻp qismi shu.' : ''} Bazani yuklab olganda ham kiradi.`}
      />
      <Part
        title="Kichik fayllar"
        holds={[`${fmtInt(f.snapshots.n)} kompaniya surati`, `${fmtInt(f.caseFeeds.n)} sud roʻyxati keshi`, `${fmtInt(f.templates.n)} oʻz shabloningiz`]}
        what={`Kompaniyalarning kunlik suratlari (24 soat yaroqli, ${mb(f.snapshots.bytes)}), sud roʻyxatlarining keshi (${mb(f.caseFeeds.bytes)}) va oʻz .docx shablonlaringiz. Kalitlar: captcha kaliti ${f.keys.vlm ? 'saqlangan' : 'yoʻq'}, Telegram boti ${f.keys.telegram ? 'saqlangan' : 'yoʻq'}, zaxira paroli ${f.keys.backupPass ? 'saqlangan (avto-zaxira uchun)' : 'saqlanmagan'}.`}
        where={`${f.snapshots.dir} · ${f.caseFeeds.dir} · ${f.templates.dir}`}
        todo="Surat va keshlar oʻzi yangilanadi. Shablonlaringiz va kalitlar bu kompyuterda xolos: kompyuter almashsa, shablonlarni nusxalang, kalitlarni qayta kiriting."
      />
      <Part
        title="Telegram zaxirasi"
        holds={tg ? [`${tg.channelsOk}/${tg.channels} kanal`, `${fmtInt(tg.buckets)} boʻlak`, `oxirgisi ${dmy(tg.created)}`] : ['hali zaxira olinmagan']}
        what="Shifrlangan nusxa: toʻlovlar, ishlar, qarorlar yozuvlari va PDF fayllari. Bot shundan oʻqiydi; kompyuter almashsa, shundan tiklanadi."
        where="Telegram kanal(lar)i (Sozlamalar › Telegram)"
        todo={tg ? 'Avto-zaxira yoqilgan boʻlsa oʻzi yangilanadi. Kompyuterda katta ish qilgandan keyin (koʻp qaror yuklash) «Zaxiralash» ni bosib qoʻying.' : 'Sozlamalar › Telegram da bot va kanalni kiriting, soʻng «Zaxiralash».'}
      />
    </div>
  )
}

export function DbTab() {
  const { st, busy, download, compact, forget } = useDbAdmin()

  return (
    <div className="dash" style={{ gridTemplateColumns: '1fr' }}>
      <DataMapCard />
      <div className="p-card rise-c">
        <div className="card-h">
          <div className="ico"><Database /></div>
          <div className="h">Maʼlumotlar bazasi</div>
          {st && <span className="badge" style={{ marginLeft: 'auto' }}>{mb(st.bytes)}</span>}
        </div>
        <p className="faint" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '2px 0 12px' }}>
          Bu karta faqat bazani koʻrsatadi: toʻlovlar, toʻlovlar orqali topilgan ishlar va ish tafsilotlari bitta SQLite faylda (<span className="mono">~/.sud-tizimi/sud.db</span>) saqlanadi. Qarorlar arxivi yuqoridagi kartada.
          Nusxa ilova ishlayotganda ham xavfsiz olinadi va brauzer orqali yuklab olinadi. Qayta tiklash: ilovani yoping, faylni shu joyga qoʻying.
        </p>
        {st?.recovery && <p className="faint" style={{ fontSize: 12.5, margin: '0 0 12px' }}>{st.recovery}</p>}
        <div className="p-row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
          <button className="btn btn-primary btn-sm" onClick={() => void download()} disabled={!!busy}>
            <Download /> {busy === 'download' ? 'Tayyorlanmoqda…' : 'Bazani yuklab olish'}
          </button>
          <button className="btn btn-outline btn-sm" onClick={() => void compact()} disabled={!!busy}>
            <Minimize2 /> {busy === 'compact' ? 'Siqilmoqda…' : 'Siqish'}
          </button>
        </div>
        {st && (
          <>
            <div className="list" style={{ marginBottom: 14 }}>
              <div className="kv"><span className="k">Toʻlovlar</span><span className="v mono">{fmtInt(st.tables.bills)}</span></div>
              <div className="kv"><span className="k">Topilgan ishlar</span><span className="v mono">{fmtInt(st.tables.foundCases)}</span></div>
              <div className="kv"><span className="k">Ish tafsilotlari</span><span className="v mono">{fmtInt(st.tables.details)}</span></div>
              <div className="kv"><span className="k">Urinilgan raqamlar</span><span className="v mono">{fmtInt(st.tables.tried)}</span></div>
              <div className="kv"><span className="k">Drayver</span><span className="v mono">{st.driver} · v{st.schemaVersion}</span></div>
              {st.legacyImport && (
                <div className="kv"><span className="k">Eski fayllardan olingan</span><span className="v mono">{fmtInt(st.legacyImport.bills)} toʻlov · {fmtInt(st.legacyImport.found)} ish · {fmtInt(st.legacyImport.details)} tafsilot</span></div>
              )}
            </div>
            {Object.keys(st.byCourt).length > 0 && (
              <div className="list" style={{ marginBottom: 14 }}>
                {Object.entries(st.byCourt).map(([c, v]) => (
                  <div className="kv" key={c}><span className="k">{COURT[c] ?? c}</span><span className="v mono">{fmtInt(v.found)} ish · {fmtInt(v.details)} tafsilot</span></div>
                ))}
              </div>
            )}
            {st.companies.length > 0 && (
              <div className="list">
                {st.companies.map((c) => (
                  <div className="kv" key={c.tin}>
                    <span className="k mono">{c.tin}</span>
                    <span className="v mono faint" style={{ fontSize: 12 }}>{fmtInt(c.bills)} toʻlov{c.loaded ? '' : ' (toʻliq emas)'} · {fmtInt(c.found)} ish</span>
                    <button className="btn btn-outline btn-sm" onClick={() => void forget(c.tin)} disabled={!!busy} aria-label="Kompaniya maʼlumotini oʻchirish">
                      <Trash2 />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
