/**
 * Client-safe pure billing helpers (P1 core extraction).
 *
 * MOVED VERBATIM from src/lib/billing.ts so client components can format
 * bills without importing the server-only SDK there. src/lib/billing.ts
 * re-exports these — one source of truth, zero behavior change.
 */

export type InvoiceStatus =
  | 'CREATED'
  | 'PARTIALLY_PAID'
  | 'PAID'
  | 'CHECKING'
  | 'CANCELLED'
  | 'USED'
  | 'BREAKED'
  | 'SENT_TO_MIB'
  | string

export interface BillListItem {
  number: string
  invoiceStatus: InvoiceStatus
  issued: number | null
}

export interface HistoryEntry {
  id: number | null
  caseId: number | null
  caseNumber: string | null
  amount: number | null // tiyins
  invoiceId: number | null
  usedUserId: number | null
  rolledBackAt: number | null
  invoiceStatus: InvoiceStatus | null
  createdAt: number | null
}

export interface CheckStatusResponse {
  requestStatus: { code: number; message: string }
  number: string | null
  invoiceStatus: InvoiceStatus | null
  amount: number | null
  paidAmount: number | null
  mustPayAmount: number | null
  balance: number | null
  overdue: number | null
  court: string | null
  courtId: number | null
  courtType: string | null
  payCategory: string | null
  payCategoryId: number | null
  description: string | null
  purpose: string | null
  purposeId: number | null
  instance: string | null
  payer: string | null
  payerId: number | null
  payerTin: string | null
  forAccount: string | null
  isInFavor: boolean | null
  claimCaseNumber: string | null
  decisionDate: number | null
  issued: number | null
  historyList: HistoryEntry[] | null
}

export interface SearchResponse {
  content: BillListItem[]
  pageNumber: number
  pageSize: number
  totalElements: number
  totalPages: number
  last: boolean
}

export interface EnrichedBill extends BillListItem {
  detail: CheckStatusResponse | null
  error?: string
}

// ---- Status helpers ----------------------------------------------------

// `uz` is Latin-Uzbek (display). `ru` is Russian (kept for reference). `en` is English.
export const COURT_TYPES: Record<string, { uz: string; ru: string; en: string }> = {
  CRIMINAL: { uz: 'Jinoyat ishlari boʻyicha sud', ru: 'Sud po ugolovnym delam', en: 'Criminal court' },
  CITIZEN: { uz: 'Fuqarolik ishlari boʻyicha sud', ru: 'Sud po grazhdanskim delam', en: 'Civil court' },
  ADMINISTRATIVE: { uz: "Maʼmuriy sud", ru: 'Administrativnyy sud', en: 'Administrative court' },
  ECONOMIC: { uz: 'Iqtisodiy sud', ru: 'Ekonomicheskiy sud', en: 'Economic court' },
  MILITARY: { uz: 'Harbiy sud', ru: 'Voennyy sud', en: 'Military court' },
}

/** the court types the case-search API accepts (core/schemas CourtTypeQuery) */
export type ApiCourtType = 'economic' | 'civil' | 'criminal' | 'administrative'

/**
 * Billing (billing.sud.uz) names a court type with ITS OWN codes (ECONOMIC · CITIZEN · ADMINISTRATIVE · CRIMINAL · MILITARY); the case
 * search and detail API takes economic · civil · criminal · administrative. A receipt that opened its case sent the billing code
 * straight through and got «courtType notoʻgʻri». This is the ONE translation: case-insensitive, accepts either vocabulary, and returns
 * null for what the case API has no equivalent for (MILITARY, unknown), so the caller decides the fallback instead of sending garbage.
 */
export function normalizeCourtType(raw: string | null | undefined): ApiCourtType | null {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'economic': return 'economic'
    case 'civil': case 'citizen': return 'civil'
    case 'criminal': return 'criminal'
    case 'administrative': return 'administrative'
    default: return null
  }
}

/**
 * The case API court for a receipt's case. Billing's code wins when the case API has an equivalent; MILITARY (and anything unknown)
 * has none, so the case-number prefix decides (1- criminal, 2-/3- civil, 4- economic, 5- administrative: the same convention as
 * `remapCourtTypeByCaseNumber`) instead of querying the wrong court with a guess. null when neither says anything.
 */
export function courtTypeForCase(rawBillingType: string | null | undefined, caseNumber: string | null | undefined): ApiCourtType | null {
  const declared = normalizeCourtType(rawBillingType)
  if (declared) return declared
  const cn = (caseNumber ?? '').trim()
  if (cn.startsWith('1-')) return 'criminal'
  if (cn.startsWith('2-') || cn.startsWith('3-')) return 'civil'
  if (cn.startsWith('4-')) return 'economic'
  if (cn.startsWith('5-')) return 'administrative'
  return null
}

/**
 * Every court a case number could belong to, the likeliest first: the first digit orders the guesses (1 criminal; 2 and 3 civil; 4 economic; 5 administrative: the
 * convention of `remapCourtTypeByCaseNumber`), and the others follow, because a case looked up in the wrong court is simply «not found» there. A number the digit says
 * nothing about is tried in economic, civil, administrative. Never empty. Used wherever a case is opened BY NUMBER with no court known (the search box, a chat link).
 */
export function courtTypeCandidates(caseNumber: string | null | undefined): ApiCourtType[] {
  switch ((caseNumber ?? '').trim().charAt(0)) {
    case '1': return ['criminal', 'civil']
    case '2':
    case '3': return ['civil', 'administrative', 'economic']
    case '4': return ['economic', 'civil', 'administrative']
    case '5': return ['administrative', 'civil', 'economic']
    default: return ['economic', 'civil', 'administrative']
  }
}

export function courtTypeLabel(type: string | null | undefined): string {
  if (!type) return '-'
  return COURT_TYPES[type]?.uz ?? type
}

export const INVOICE_STATUSES: Record<string, { uz: string; ru: string; en: string }> = {
  CREATED: { uz: "Toʻlanmagan", ru: 'Ne oplacheno', en: 'Not paid' },
  PARTIALLY_PAID: { uz: 'Qisman toʻlangan', ru: 'Chastichno oplacheno', en: 'Partially paid' },
  PAID: { uz: 'Toʻliq toʻlangan', ru: 'Polnostyu oplacheno', en: 'Fully paid' },
  CHECKING: { uz: 'Tranzaksiya tasdiqlanishi kutilmoqda', ru: 'Ozhidaetsya podtverzhdenie', en: 'Awaiting confirmation' },
  CANCELLED: { uz: 'Bekor qilingan', ru: 'Otmenena', en: 'Cancelled' },
  USED: { uz: 'Foydalanilgan', ru: 'Ispolzovana', en: 'Used' },
  BREAKED: { uz: 'Nomaʼlum xatolik', ru: 'Neizvestnaya oshibka', en: 'Error' },
  SENT_TO_MIB: { uz: 'MIBga yuborilgan', ru: 'Otpravlen v BPI', en: 'Sent to BPI' },
}

export function statusLabel(status: string | null | undefined): string {
  if (!status) return 'Unknown'
  return INVOICE_STATUSES[status]?.uz ?? INVOICE_STATUSES[status]?.en ?? status
}

/** Map a status to a coarse "payment" bucket for badges. */
export function paymentBucket(status: string | null | undefined): 'paid' | 'partial' | 'unpaid' | 'other' {
  switch (status) {
    case 'PAID':
    case 'USED':
      return 'paid'
    case 'PARTIALLY_PAID':
      return 'partial'
    case 'CREATED':
      return 'unpaid'
    default:
      return 'other'
  }
}

/** Normalize the payCategory string to a friendly "davlat boji / pochta / other". */
export function categoryLabel(category: string | null | undefined): {
  label: string
  kind: 'davlat_boji' | 'pochta' | 'other'
} {
  if (!category) return { label: '-', kind: 'other' }
  const c = category.toLowerCase()
  if (c.includes('pochta') || c.includes('почта')) return { label: 'Pochta', kind: 'pochta' }
  if (c.includes('boj') || c.includes('boji') || c.includes('бож') || c.includes('пошлин')) {
    if (c.includes('davlat') || c.includes('давлат') || c.includes('госуд')) {
      return { label: 'Davlat boji', kind: 'davlat_boji' }
    }
    return { label: 'Davlat boji', kind: 'davlat_boji' }
  }
  return { label: category, kind: 'other' }
}

// Amounts on billing.sud.uz are expressed in tiyins (1/100 of a sum).
export function tiyinsToSum(tiyins: number | null | undefined): number {
  if (tiyins == null) return 0
  return tiyins / 100
}

export function formatSum(tiyins: number | null | undefined): string {
  const sum = tiyinsToSum(tiyins)
  return new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(sum)
}

/** «12.09.2026 10:00» (the app's date format; it used to print «12 Sept 2026, 10:00» through toLocaleString('en-GB'): an English month in an Uzbek document) */
export function formatDate(ts: number | null | undefined): string {
  if (!ts) return '-'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '-'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * A claim amount as the court site gave it. «272 628 881,58» is already formatted and stays; a bare «1000000» is grouped («1 000 000»);
 * anything else (text, «-») is returned untouched. Never invents digits.
 */
export function formatClaimAmount(raw: string | null | undefined): string {
  const t = (raw ?? '').trim()
  const m = /^(\d+)(?:[.,](\d+))?$/.exec(t)
  if (!m) return t
  const int = m[1].replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return m[2] !== undefined ? `${int},${m[2]}` : int
}

// ---- Aggregations for the UI ------------------------------------------

export interface BillSummary {
  total: number
  paid: number
  partial: number
  unpaid: number
  totalAmount: number
  totalPaid: number
  totalBalance: number
}

export function summarizeBills(bills: EnrichedBill[]): BillSummary {
  const s: BillSummary = {
    total: bills.length,
    paid: 0,
    partial: 0,
    unpaid: 0,
    totalAmount: 0,
    totalPaid: 0,
    totalBalance: 0,
  }
  for (const b of bills) {
    const status = b.detail?.invoiceStatus ?? b.invoiceStatus
    const bucket = paymentBucket(status)
    if (bucket === 'paid') s.paid++
    else if (bucket === 'partial') s.partial++
    else if (bucket === 'unpaid') s.unpaid++
    const d = b.detail
    if (d) {
      s.totalAmount += d.amount ?? 0
      s.totalPaid += d.paidAmount ?? 0
      s.totalBalance += d.balance ?? 0
    }
  }
  return s
}
