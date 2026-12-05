/** The shape of `/api/bills/analysis` (the server builds it in `lib/bills-analysis`; money in tiyins). Types only, so the browser never imports the server module. */
export interface BillsAnalysis {
  months: Array<{ yymm: number; count: number; amount: number; paid: number }>
  aging: Array<{ label: string; fromDays: number; count: number; owed: number }>
  courts: Array<{ court: string; count: number; amount: number }>
  categories: Array<{ cat: string; count: number; amount: number }>
  payers: Array<{ payer: string; payerTin: string; count: number; amount: number; owed: number; overdue: number }>
}
