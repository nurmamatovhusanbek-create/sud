/**
 * The words that cross from the captcha code to the download job (a message is all that survives the routes): the local reader could not solve the order's captcha while every
 * model's quota is used up. NOT a failure of the order or of the site: the order is skipped (kept for a later try) and the job goes on with the next one.
 */
export const READER_MISSED = 'Mahalliy oʻqigich captchani yecha olmadi (model kvotasi tugagan): qaror keyinroq qayta uriniladi'
export const READER_MISSED_RE = /Mahalliy oʻqigich captchani yecha olmadi/

/**
 * «Reader first»: how many pictures of one token request the LOCAL reader may take before the paid model (VLM) is asked at all. The reader reads about half of the pictures
 * (the rest it cannot read, or reads wrongly and the site refuses), and a new picture costs two cheap calls to the site while a model call costs quota, which ten download lanes
 * burn ten times faster. `0` = the old way (the model answers whatever the reader cannot).
 */
export const READER_FIRST_DEFAULT = 5
export const READER_FIRST_MAX = 10
export const clampReaderTries = (n: unknown): number => {
  const v = typeof n === 'number' ? n : Number(n)
  return Number.isFinite(v) ? Math.min(READER_FIRST_MAX, Math.max(0, Math.round(v))) : READER_FIRST_DEFAULT
}
