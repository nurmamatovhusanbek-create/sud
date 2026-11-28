import { guard, coalesce } from '@/server/middleware'
import { jsonOk, jsonFail } from '@/server/envelope'
import { courtCasesSource, courtListSource } from '@/sources'
import { getCaseBundle, clearCourtCaseCache } from '@/lib/court-case'
import { hasCase, servedCaseDetail } from '@/lib/served-case'
import { courtTypeCandidates } from '@/core/billing-format'
import { viaSnapshot, type SnapshotPart } from '@/lib/snapshot-store'
import { StirQuery, PinflQuery, CourtTypeQuery } from '@/core/schemas'
import { logger } from '@/infra/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

const log = logger('api:court-cases')

const SNAPSHOT_COURTS = new Set(['economic', 'civil', 'administrative'])
const CASE_NUMBER_RE = /^\d+-[\d-]+\/\d+$/

/**
 * GET /api/court-cases?courtType=economic&mode=tin&value=302678824
 *   → case search via the court-cases adapter (worker-routed racing preserved)
 * GET /api/court-cases?courtType=economic&detail=4-1001-2605/14720   (courtType=auto: the court is not known, the number's first digit orders the guesses)
 *   → full case detail (instances, hearings, decisions); `meta.courtType` says which court had it
 */
export const GET = guard(async (req) => {
  const url = new URL(req.url)
  const courtTypeRaw = url.searchParams.get('courtType')
  const modeRaw = url.searchParams.get('mode')
  const value = url.searchParams.get('value')
  const detail = url.searchParams.get('detail')

  // Case-detail mode
  if (detail) {
    // `courtType=auto` (or none) = «the court is not known»: the number's first digit orders the guesses. A KNOWN court is tried first; a case that is not found there
    // is looked for in the likely others before the answer is «not found» (the court is a guess whenever the case was opened from a search box or a link).
    const auto = !courtTypeRaw || courtTypeRaw === 'auto'
    const ct = auto ? null : CourtTypeQuery.safeParse(courtTypeRaw)
    if (ct && !ct.success) return jsonFail("courtType notoʻgʻri", 'bad_request', 400)
    // the number becomes part of an upstream URL path: only the case-number shape gets there
    if (!CASE_NUMBER_RE.test(detail)) return jsonFail('Ish raqami formati: X-XXXX-XXXX/XXXXX', 'bad_request', 400)
    // «Yangilash»: ask the court about THIS case only. A failure is an error (the page keeps what it shows); the stored copy is untouched.
    const refresh = url.searchParams.get('refresh') === '1'
    const tinRaw = url.searchParams.get('tin')
    const tin = tinRaw && StirQuery.safeParse(tinRaw).success ? tinRaw : undefined
    const order = [...new Set([...(ct?.success ? [ct.data] : []), ...courtTypeCandidates(detail)])]
    try {
      let last: Awaited<ReturnType<typeof servedCaseDetail>> | null = null
      let lastType = order[0]
      for (const type of order) {
        const served = await coalesce(`case-detail:${type}:${detail}:${refresh ? 'r' : 'c'}:${tin ?? ''}`, () =>
          servedCaseDetail(type, detail, getCaseBundle, { refresh, tin }),
        )
        last = served
        lastType = type
        if (hasCase(served.data)) break
        log.info('case not found in this court', { courtType: type, tried: order.indexOf(type) + 1, of: order.length })
      }
      const served = last!
      if (refresh && tin) clearCourtCaseCache(tin) // the 10 min memory of that company's list holds the old row
      return jsonOk(served.data, {
        meta: { courtType: lastType, cached: served.fromStore, fetchedAt: served.fetchedAt, ...(served.stale ? { stale: true } : {}), ...(served.frozen ? { frozen: true } : {}) },
      })
    } catch (e) {
      return jsonFail(e instanceof Error ? e.message : "Ish tafsilotlarini olib boʻlmadi", 'upstream_error', 502)
    }
  }

  // Search mode
  if (!courtTypeRaw || !modeRaw || !value) {
    return jsonFail('Missing parameters. Required: courtType, mode, value', 'bad_request', 400)
  }
  const ct = CourtTypeQuery.safeParse(courtTypeRaw)
  if (!ct.success) return jsonFail("courtType notoʻgʻri", 'bad_request', 400)
  if (!['tin', 'caseNumber', 'pinfl'].includes(modeRaw)) {
    return jsonFail("mode notoʻgʻri", 'bad_request', 400)
  }
  const mode = modeRaw as 'tin' | 'caseNumber' | 'pinfl'

  if (mode === 'tin') {
    const v = StirQuery.safeParse(value)
    if (!v.success) return jsonFail("STIR aynan 9 ta raqamdan iborat boʻlishi kerak", 'bad_request', 400)
  }
  if (mode === 'pinfl') {
    const v = PinflQuery.safeParse(value)
    if (!v.success) return jsonFail("PINFL aynan 14 ta raqamdan iborat boʻlishi kerak", 'bad_request', 400)
  }
  if (mode === 'caseNumber' && !CASE_NUMBER_RE.test(value)) {
    return jsonFail(
      'Ish raqami formati: X-XXXX-XXXX/XXXXX (masalan, 4-1001-2605/14720 yoki 4-10-2514/671)',
      'bad_request',
      400,
    )
  }

  try {
    // a company's court list (economic / civil / administrative) is kept for a day; `force=1` is the hard refresh
    if (mode === 'tin' && SNAPSHOT_COURTS.has(ct.data)) {
      const force = url.searchParams.get('force') === '1'
      const served = await coalesce(`court-snap:${ct.data}:${value}:${force ? 'f' : 'c'}`, () =>
        viaSnapshot(
          value,
          `court:${ct.data}` as SnapshotPart,
          { force, storable: (r) => !r.incomplete },
          () => courtListSource.run({ courtType: ct.data, mode, value }, { force }),
        ),
      )
      return jsonOk({ cases: served.data.cases }, {
        meta: { cached: served.fromSnapshot, fetchedAt: served.fetchedAt, ...(served.stale ? { stale: true } : {}), ...(served.data.capped ? { capped: true } : {}) },
      })
    }
    const cases = await coalesce(`court:${ct.data}:${mode}:${value}`, () =>
      courtCasesSource.run({ courtType: ct.data, mode, value }),
    )
    return jsonOk({ cases })
  } catch (e) {
    log.error('court search failed', { courtType: ct.data, error: e instanceof Error ? e.message : String(e) })
    return jsonFail(e instanceof Error ? e.message : "Sud ishlarini qidirib boʻlmadi", 'upstream_error', 502)
  }
})
