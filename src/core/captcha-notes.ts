/**
 * The words that cross from the captcha code to the download job (a message is all that survives the routes): the local reader could not solve the order's captcha while every
 * model's quota is used up. NOT a failure of the order or of the site: the order is skipped (kept for a later try) and the job goes on with the next one.
 */
export const READER_MISSED = 'Mahalliy oʻqigich captchani yecha olmadi (model kvotasi tugagan): qaror keyinroq qayta uriniladi'
export const READER_MISSED_RE = /Mahalliy oʻqigich captchani yecha olmadi/
