/** The shape of `/api/data-gaps` (built by `lib/data-gaps`). Types only, so the browser never imports the server module. */
export interface CompanyGaps {
  tin: string
  name: string
  /** ms of the last refresh; 0 = never */
  refreshedAt: number
  bills: number
  /** the bills load finished (false = it stopped half way, or was never run) */
  billsComplete: boolean
  /** stored bills that name no case: nothing can be looked up from them */
  billsWithoutCase: number
  /** distinct cases the bills and the found cases name */
  cases: number
  /** … whose parties the Tomonlar job has not looked at yet */
  casesNotLookedAt: number
  /** parties that are companies but have no STIR yet */
  partiesWithoutStir: number
}
