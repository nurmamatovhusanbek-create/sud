/** The shape of `/api/shared-opponents` (built by `lib/shared-opponents`). Types only, so the browser never imports the server module. */
export interface SharedOpponent {
  tin: string
  name: string
  cases: number
  plaintiff: number
  defendant: number
  companies: Array<{ tin: string; name: string; cases: number }>
}
