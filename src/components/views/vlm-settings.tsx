'use client'

/**
 * Settings › Captcha (VLM) — the vision model that reads billing.sud.uz's arithmetic captcha. Every operator brings
 * their own key: pick a provider (Z.ai, Groq or any OpenAI-compatible one), paste the key, press «Sinash». The test
 * sends two small pictures with a known answer, so it proves the key is accepted AND that the model can read images
 * (a text-only model is told apart from a wrong key). The key is stored on this computer only and is never shown again.
 */

import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Download, FlaskConical, Trash2, XCircle, ScanEye } from 'lucide-react'
import { toast } from '@/lib/notify'
import { SelectField } from '@/components/ui-custom/select-field'
import { authHeaders, privilegedHeaders } from '@/lib/api-client'
import { VLM_PRESETS, presetOf, type VlmFailure, type VlmProvider } from '@/core/vlm'

interface SavedProvider {
  id: string
  provider: VlmProvider
  baseUrl: string
  model: string
  keyHint: string
}
interface Status {
  configured: boolean
  source: 'saved' | 'env' | 'none'
  providers: SavedProvider[]
  env?: { baseUrl: string; keyHint: string }
  /** the captcha memory (lib/captcha-memory): present on the GET */
  captcha?: { stored: number; labelled: number; hitPercent: number; model_calls: number; memory_hits: number; refused_remembered: number; refused_model: number; accepted_model: number; routes?: { route: string; direct: number; challenge: number; directPercent: number }[]; local_used: number; refused_local: number; accepted_local: number; reader_missed?: number; bytes?: number; readerTries?: number; reader?: { mode: 'unavailable' | 'shadow' | 'live' | 'paused'; problem: string | null; shadowReadings: number; shadowAccuracy: number; liveAnswers: number; liveAccuracy: number; refusedLastHour: number; hourlyCap: number; need: string[] } }
}
interface ReaderTestOut {
  stored: number
  tested: number
  correct: number
  unreadable: number
  accuracyPercent: number
  misses: Array<{ expr: string; read: string; answer: number; readAnswer: number | null }>
  ms: number
}
interface TestOut {
  ok: boolean
  reason?: VlmFailure | 'weak'
  detail?: string
  correct: number
  asked: number
  ms: number
}

const REASON: Record<string, string> = {
  bad_key: 'Kalit qabul qilinmadi (401/403): kalitni tekshiring',
  bad_model: 'Bunday model topilmadi: model nomini tekshiring',
  not_vision: 'Kalit ishlaydi, lekin bu model rasm oʻqiy olmaydi: vision modelini tanlang',
  rate_limited: 'Limit tugadi yoki juda tez (429): kalit yaroqli, birozdan soʻng qayta sinang',
  http_error: 'Taʼminotchi xato qaytardi',
  network: 'Taʼminotchiga ulanib boʻlmadi',
  timeout: 'Javob kelmadi (vaqt tugadi)',
  empty: 'Model boʻsh javob qaytardi',
  weak: 'Model rasmni oʻqidi, lekin javoblari notoʻgʻri: kuchliroq vision modelini tanlang',
}

const unwrap = async <T,>(res: Response): Promise<{ ok: true; data: T } | { ok: false; error: string }> => {
  const j = (await res.json().catch(() => null)) as { ok?: boolean; data?: T; error?: string } | null
  return j && j.ok && j.data ? { ok: true, data: j.data } : { ok: false, error: j?.error || `HTTP ${res.status}` }
}

export function VlmTab() {
  const [status, setStatus] = useState<Status | null>(null)
  const [provider, setProvider] = useState<VlmProvider>('zai')
  const [baseUrl, setBaseUrl] = useState(presetOf('zai').baseUrl)
  const [model, setModel] = useState(presetOf('zai').model)
  const [apiKey, setApiKey] = useState('')
  /** the saved entry being edited (empty key = keep its key); null = adding a new key */
  const [editId, setEditId] = useState<string | null>(null)
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [out, setOut] = useState<TestOut | null>(null)
  const [rt, setRt] = useState<ReaderTestOut | null>(null)
  const [rtBusy, setRtBusy] = useState<'test' | 'export' | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await unwrap<Status>(await fetch('/api/settings/vlm', { headers: authHeaders() }))
      if (r.ok && typeof r.data.configured === 'boolean' && Array.isArray(r.data.providers)) setStatus(r.data)
    } catch {
      /* the form still works without it */
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  /** the local reader against this computer's own picture base (local only: no site, no model) */
  const testReaderNow = async () => {
    setRtBusy('test')
    try {
      const r = await unwrap<ReaderTestOut>(await fetch('/api/settings/captcha-test?limit=300', { headers: authHeaders() }))
      if (r.ok) setRt(r.data)
      else toast.error(r.error)
    } catch {
      toast.error('Tarmoq xatosi')
    }
    setRtBusy(null)
  }
  /** how many pictures the local reader takes before the paid model is asked */
  const saveReaderTries = async (n: number) => {
    try {
      const res = await fetch('/api/settings/captcha-policy', { method: 'POST', headers: privilegedHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ readerTries: n }) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      toast.success(n ? `Oʻqigich birinchi: modeldan oldin ${n} ta rasm` : 'Oʻqigich birinchi oʻchirildi: oʻqiy olmagan rasmni model yechadi')
      await load()
    } catch {
      toast.error('Saqlab boʻlmadi')
    }
  }
  /** the picture base as one file to keep or hand over */
  const exportPictures = async () => {
    setRtBusy('export')
    try {
      const res = await fetch('/api/settings/captcha-export', { headers: authHeaders() })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = `captcha-pictures-${new Date().toISOString().slice(0, 10)}.jsonl.gz`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      toast.error('Rasmlar bazasini yuklab boʻlmadi')
    }
    setRtBusy(null)
  }

  const pick = (p: VlmProvider) => {
    const pr = presetOf(p)
    setProvider(p)
    setBaseUrl(pr.baseUrl)
    setModel(pr.model)
    setEditId(null)
    setOut(null)
  }

  const body = () => JSON.stringify({ provider, baseUrl, model, apiKey, ...(editId ? { id: editId } : {}) })
  const editing = status?.providers.find((p) => p.id === editId) ?? null
  const haveKey = !!apiKey.trim() || !!editing

  async function test() {
    setBusy('test')
    setOut(null)
    const id = toast.loading('Kalit va model sinalmoqda…')
    try {
      const res = await fetch('/api/settings/vlm/test', { method: 'POST', headers: privilegedHeaders({ 'Content-Type': 'application/json' }), body: body() })
      const r = await unwrap<TestOut>(res)
      if (!r.ok || typeof r.data.ok !== 'boolean') {
        toast.error(`Sinov oʻtmadi: ${r.ok ? 'javob shakli notoʻgʻri' : r.error}`, { id })
        return
      }
      setOut(r.data)
      if (r.data.ok) toast.success(`Ishlayapti: model rasmni oʻqiydi · ${r.data.ms} ms`, { id })
      else toast.error(REASON[r.data.reason ?? ''] ?? 'Sinov oʻtmadi', { id })
    } catch {
      toast.error('Sinovni oʻtkazib boʻlmadi', { id })
    } finally {
      setBusy(null)
    }
  }

  async function save() {
    setBusy('save')
    try {
      const res = await fetch('/api/settings/vlm', { method: 'POST', headers: privilegedHeaders({ 'Content-Type': 'application/json' }), body: body() })
      const r = await unwrap<Status>(res)
      if (r.ok) {
        setStatus(r.data)
        setApiKey('')
        setEditId(null)
        toast.success('Saqlandi: captcha saqlangan kalitlar bilan navbatma-navbat oʻqiladi')
      } else toast.error(`Saqlanmadi: ${r.error}`)
    } catch {
      toast.error('Saqlab boʻlmadi')
    } finally {
      setBusy(null)
    }
  }

  async function forget(id: string) {
    try {
      const res = await fetch(`/api/settings/vlm?id=${encodeURIComponent(id)}`, { method: 'DELETE', headers: privilegedHeaders() })
      const r = await unwrap<Status>(res)
      if (r.ok) {
        setStatus(r.data)
        setOut(null)
        toast.success('Oʻchirildi')
      }
    } catch {
      toast.error('Oʻchirib boʻlmadi')
    }
  }

  const pr = presetOf(provider)

  return (
    <div className="dash" style={{ gridTemplateColumns: '1fr' }}>
      <div className="p-card rise-c">
        <div className="card-h">
          <div className="ico"><ScanEye /></div>
          <h2>Captcha oʻqish (VLM)</h2>
          {status?.configured && (
            <span className="badge b-pos" style={{ marginLeft: 'auto' }}>
              {status.source === 'saved' ? `${status.providers.length} ta saqlangan` : `Muhit oʻzgaruvchisi · ${status.env?.keyHint}`}
            </span>
          )}
        </div>
        <p className="faint" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '2px 0 12px' }}>
          billing.sud.uz baʼzan arifmetik rasm-captcha soʻraydi; uni rasm oʻqiy oladigan (vision) model yechadi. Har bir foydalanuvchi oʻz kalitini kiritadi,
          bir nechta taʼminotchini, hatto bitta taʼminotchining bir nechta kalitini (har bir loyihaning oʻz bepul limiti bor) qoʻshish mumkin: ular navbatma-navbat ishlatiladi, biri limitga yetsa yoki xato bersa darrov keyingisi ishlaydi.
          Kalitlar faqat shu kompyuterda (<span className="mono">~/.sud-tizimi/vlm.json</span>) saqlanadi, brauzerga qaytarilmaydi va hech qachon gitga tushmaydi.
          {!status?.configured && ' Hozircha kalit yoʻq: captcha talab qilinsa hisob-kitob (toʻlovlar) olinmaydi.'}
        </p>

        {status?.captcha && (
          <div className="kv" style={{ marginBottom: 12 }}>
            <span className="k">
              <b>Captcha xotirasi</b>
              <span className="faint" style={{ fontSize: 12, display: 'block' }}>
                Sayt qabul qilgan har bir rasm javobi bilan saqlanadi; shu rasm qayta kelsa, model chaqirilmaydi. Hozircha rasmlar deyarli takrorlanmaydi (shovqin va shrift har safar boshqa): asosiy foyda moʻljallangan keyingi bosqich uchun belgilangan namunalar toʻplami.
              </span>
            </span>
            <span className="mono" style={{ fontSize: 12, textAlign: 'right' }}>
              {status.captcha.stored} ta saqlangan ({status.captcha.labelled} ta ifodali){status.captcha.bytes ? `, ${Math.max(1, Math.round(status.captcha.bytes / 1_048_576))} MB` : ''}<br />
              model: {status.captcha.model_calls} · xotira: {status.captcha.memory_hits} ({status.captcha.hitPercent}%)<br />
              sayt rad etdi: {status.captcha.refused_model} (model), {status.captcha.refused_remembered} (xotira)
              {!!status.captcha.reader_missed && <><br />oʻqigich oʻqiy olmagan rasmlar: {status.captcha.reader_missed}</>}
              {status.captcha.reader && (
                <>
                  <br />
                  mahalliy oʻqigich: {{ live: 'ISHLAYAPTI', shadow: 'kuzatmoqda (hali javob bermaydi)', paused: 'vaqtincha toʻxtatilgan', unavailable: 'ishlamaydi' }[status.captcha.reader.mode]}
                  {status.captcha.reader.mode === 'shadow' && ` · modelga solishtirish: ${status.captcha.reader.shadowReadings} ta, ${status.captcha.reader.shadowAccuracy}% mos`}
                  {status.captcha.reader.mode !== 'shadow' && status.captcha.reader.mode !== 'unavailable' && ` · oʻzi yechgan: ${status.captcha.local_used}, sayt qabul qildi: ${status.captcha.accepted_local}, rad etdi: ${status.captcha.refused_local} (soʻnggi soatda ${status.captcha.reader.refusedLastHour}/${status.captcha.reader.hourlyCap})`}
                  {status.captcha.reader.mode === 'unavailable' && status.captcha.reader.problem && <><br />sabab: {status.captcha.reader.problem}</>}
                  {status.captcha.reader.mode === 'shadow' && status.captcha.reader.need.length > 0 && <><br />yoqilishi uchun: {status.captcha.reader.need.join('; ')}</>}
                </>
              )}
              {!!status.captcha.routes?.length && (
                <>
                  <br />
                  rasmsiz token (yoʻl: %):{' '}
                  {status.captcha.routes.map((r) => `${r.route} ${r.directPercent}% (${r.direct}/${r.direct + r.challenge})`).join(' · ')}
                </>
              )}
            </span>
          </div>
        )}
        {status?.captcha && status.captcha.readerTries !== undefined && (
          <div className="kv" style={{ marginBottom: 12 }}>
            <span className="k">
              <b>Oʻqigich birinchi, model ikkinchi</b>
              <span className="faint" style={{ fontSize: 12, display: 'block' }}>
                Mahalliy oʻqigich ishlayotgan boʻlsa, u oʻqiy olmagan rasm modelga berilmaydi: yangi rasm olinadi (saytga ikkita arzon soʻrov) va shu yerda yozilgan songacha oʻqigich urinadi; faqat shundan keyin model javob beradi. Parallel yuklashda model kvotasi shuning uchun sekin tugaydi. 0 = eski tartib.
              </span>
            </span>
            <SelectField size="sm" value={String(status.captcha.readerTries)} ariaLabel="Modeldan oldin nechta rasm oʻqigichga beriladi" onChange={(v) => void saveReaderTries(Number(v))}>
              {[0, 2, 3, 5, 8, 10].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? 'oʻchiq (eski tartib)' : `${n} ta rasm`}
                </option>
              ))}
            </SelectField>
          </div>
        )}
        {!!status?.captcha?.stored && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-outline btn-sm" disabled={!!rtBusy} onClick={() => void testReaderNow()} title="Faqat shu kompyuterda: saqlangan rasmlarni mahalliy oʻqigich oʻqiydi, saytga ham, modelga ham soʻrov ketmaydi">
                <FlaskConical />
                <span>{rtBusy === 'test' ? 'Sinalmoqda…' : 'Oʻqigichni oʻz rasmlarimda sinash'}</span>
              </button>
              <button className="btn btn-outline btn-sm" disabled={!!rtBusy} onClick={() => void exportPictures()} title="Saqlangan rasmlar javobi bilan bitta fayl (.jsonl.gz): oʻzingizda saqlash yoki berish uchun. Shaxsiy maʼlumot yoʻq">
                <Download />
                <span>{rtBusy === 'export' ? 'Tayyorlanmoqda…' : 'Rasmlar bazasini yuklab olish'}</span>
              </button>
            </div>
            {rt && (
              <div className="faint" style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 8 }} role="status">
                Soʻnggi {rt.tested} ta rasmdan (bazada {rt.stored}) oʻqigich <b>{rt.correct}</b> tasini toʻgʻri yechdi: <b>{rt.accuracyPercent}%</b>
                {rt.unreadable ? ` · oʻqiy olmagani ${rt.unreadable}` : ''} · {Math.round(rt.ms / 100) / 10} soniya. Taxminan har uchtadan ikkitasi toʻgʻri boʻlsa yetarli: xato javobni sayt rad etadi, keyingi rasm olinadi.
                {rt.misses.length > 0 && (
                  <div className="mono" style={{ marginTop: 4 }}>
                    xatolar (rasmda → oʻqigich): {rt.misses.map((m) => `${m.expr} → ${m.read}`).join(' · ')}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {!!status?.providers.length && (
          <div className="list" style={{ marginBottom: 14 }}>
            {status.providers.map((p, i) => (
              <div className="kv" key={p.id}>
                <span className="k" style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span className="faint mono" style={{ fontSize: 12 }}>{i + 1}.</span>
                  <b>{presetOf(p.provider).label}</b>
                  <span className="mono faint" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.model} · {p.keyHint}</span>
                </span>
                <span style={{ display: 'flex', gap: 6 }}>
                  <button className="btn btn-outline btn-sm" onClick={() => { setProvider(p.provider); setBaseUrl(p.baseUrl); setModel(p.model); setApiKey(''); setEditId(p.id); setOut(null) }}>
                    Tahrirlash
                  </button>
                  <button className="btn btn-outline btn-sm" onClick={() => void forget(p.id)} disabled={!!busy} aria-label="Oʻchirish">
                    <Trash2 />
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="p-row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {VLM_PRESETS.map((x) => (
            <button key={x.provider} className={`btn btn-sm ${provider === x.provider ? 'btn-primary' : 'btn-outline'}`} onClick={() => pick(x.provider)}>
              {x.label}
            </button>
          ))}
        </div>
        <p className="faint" style={{ fontSize: 12.5, margin: '0 0 12px' }}>
          {pr.note}
          {pr.keyPage ? <> Kalit: <span className="mono">{pr.keyPage}</span>.</> : null}
        </p>

        <div style={{ display: 'grid', gap: 10 }}>
          <label className="field" style={{ height: 40 }}>
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="Manzil: https://…/v1" spellCheck={false} style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }} />
          </label>
          <label className="field" style={{ height: 40 }}>
            <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Model nomi (rasm qabul qiladigan)" spellCheck={false} style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }} />
          </label>
          <label className="field" style={{ height: 40 }}>
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={editing ? `API kalit (${editing.keyHint}) — oʻzgartirmaslik uchun boʻsh qoldiring` : status?.providers.some((p) => p.provider === provider) ? 'Yangi API kalit (boshqa Google/Groq loyihasidan) — yana bir kalit sifatida qoʻshiladi' : 'API kalit'}
              spellCheck={false}
              style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}
            />
          </label>
        </div>

        <div className="p-row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
          <button className="btn btn-outline" onClick={() => void test()} disabled={!haveKey || !baseUrl.trim() || !model.trim() || !!busy}>
            {busy === 'test' ? <span className="spinner" /> : <FlaskConical />}
            Sinash
          </button>
          <button className="btn btn-primary" onClick={() => void save()} disabled={!haveKey || !baseUrl.trim() || !model.trim() || !!busy}>
            {busy === 'save' ? <span className="spinner" /> : null}
            {editing ? 'Yangilash' : 'Qoʻshish'}
          </button>
        </div>

        {out && (
          <div className="kv" style={{ marginTop: 14 }}>
            <span className="k" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {out.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
              {out.ok ? 'Kalit qabul qilindi va model rasmni toʻgʻri oʻqidi' : (REASON[out.reason ?? ''] ?? 'Sinov oʻtmadi')}
            </span>
            <span className={`badge ${out.ok ? 'b-pos' : 'b-warn'}`}>
              {out.correct}/{out.asked} · {out.ms} ms
            </span>
          </div>
        )}
        {out && !out.ok && out.detail && <div className="faint mono" style={{ fontSize: 12, marginTop: 6, wordBreak: 'break-word' }}>{out.detail}</div>}
      </div>
    </div>
  )
}
