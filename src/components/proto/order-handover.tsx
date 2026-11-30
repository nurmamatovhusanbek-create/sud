'use client'

/**
 * The hand-over for an order public.sud.uz would not give automatically (it wants a person to pass its captcha):
 * open the site, save the PDF there, pick it here. Shared by the case drawer and the Qarorlar search.
 */

import { ExternalLink, FileArchive, Loader2, RefreshCw, Upload } from 'lucide-react'

export function OrderHandover({ importing, busy, onFile, onHar, onRetry }: { importing: boolean; busy: boolean; onFile: (f: File | undefined) => void; onHar?: (f: File[]) => void; onRetry: () => void }) {
  return (
    <div className="dw-orders-empty" style={{ display: 'grid', gap: 8 }}>
      <span>
        public.sud.uz endi qarorni faqat odam tasdiqlagandan keyin beradi. Qarorni shu saytda oʻzingiz ochib, PDF ni saqlang va shu yerga tanlang — u bir marta saqlanadi.
      </span>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <a className="btn btn-outline btn-sm" href="https://public.sud.uz/" target="_blank" rel="noopener noreferrer">
          <ExternalLink />
          <span>public.sud.uz ni ochish</span>
        </a>
        <label className="btn btn-outline btn-sm" style={{ cursor: importing ? 'wait' : 'pointer' }}>
          {importing ? <Loader2 className="spin" /> : <Upload />}
          <span>PDF ni tanlash</span>
          <input type="file" accept="application/pdf,.pdf" hidden disabled={importing} onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = '' }} />
        </label>
        {onHar && <HarPicker importing={importing} onHar={onHar} />}
        <button className="btn btn-outline btn-sm" disabled={busy} onClick={onRetry} title="Avtomatik yuklashni yana bir bor sinab koʻrish">
          <RefreshCw />
          <span>Avtomatik qayta urinish</span>
        </button>
      </div>
    </div>
  )
}

/** «HAR dan yuklash»: one file saved from the browser holds the order PDF (no download button needed). Used here and on the Qarorlar page. */
export function HarPicker({ importing, onHar, note }: { importing: boolean; onHar: (f: File[]) => void; note?: string }) {
  return (
    <label className="btn btn-outline btn-sm" style={{ cursor: importing ? 'wait' : 'pointer' }} title="Brauzerdan saqlangan HAR fayldan qarorni oʻzi topib saqlaydi">
      {importing ? <Loader2 className="spin" /> : <FileArchive />}
      <span>{importing && note ? note : 'HAR fayldan yuklash'}</span>
      <input type="file" accept=".har,application/json" multiple hidden disabled={importing} onChange={(e) => { onHar([...(e.target.files ?? [])]); e.target.value = '' }} />
    </label>
  )
}

/** The four steps, short enough to follow without knowing DevTools. */
export function HarHowTo() {
  return (
    <details className="faint" style={{ fontSize: 12.5 }}>
      <summary style={{ cursor: 'pointer' }}>Qaror faqat oynada koʻrinsa: qanday saqlayman?</summary>
      <ol style={{ margin: '6px 0 0', paddingLeft: 18, display: 'grid', gap: 3 }}>
        <li>public.sud.uz da <b>F12</b> bosing va yuqoridagi <b>Network</b> yorligʻini oching.</li>
        <li>Sahifani yangilang (<b>F5</b>), ish raqamini qidiring va qarorni oching. Oyna toʻliq yuklanguncha kuting. (Qidiruv ham yozilishi kerak: shunda ilova qaror qaysi ishniki ekanini biladi.)</li>
        <li>Network oynasining yuqori qatorida (oʻng tomonda) <b>pastga qaragan strelka</b> belgisini bosing va <b>Export HAR (sanitized)</b> ni tanlang. Har bir saqlashda bitta fayl chiqadi: koʻp sahifa koʻrsangiz, har 5-10 sahifada saqlab boring.</li>
        <li>Agar ilova «qaror fayli topilmadi» desa, xuddi shu joydan <b>Export HAR (with sensitive data)</b> ni tanlang.</li>
        <li>Shu fayl(lar)ni yuqoridagi <b>HAR fayldan yuklash</b> orqali tanlang: bir nechta faylni birdan belgilash mumkin, bir-birini qoplasa ham xavfsiz (faqat yangisi qoʻshiladi). Keyin HAR fayllarni oʻchirib tashlang.</li>
      </ol>
    </details>
  )
}
