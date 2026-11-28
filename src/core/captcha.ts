/**
 * The arithmetic captcha of recaptcha.sud.uz («7 - 3», «10 + 4», «3 × 7») read from a model's reply. Pure.
 *
 * The model is asked for the EXPRESSION, not the result: we calculate it ourselves (a model's own arithmetic is the part that goes wrong), the reply is a few
 * characters, and the expression is what a verified record keeps (it is the label of the picture). A reply that is only a number is still understood.
 */

export const CAPTCHA_PROMPT =
  'This image shows a simple arithmetic problem: two integers and one operator (+, -, × or ÷), drawn in a distorted font with noise lines and dots over it. Ignore the noise. Reply with ONLY the expression exactly as drawn, with no result, no "=" and no words, for example: 12+7 or 9-3 or 4×6.'

export interface CaptchaReading {
  /** the number to send to the site */
  answer: number
  /** the expression as read («10+4»), null when the model gave only a number */
  expr: string | null
}

const OPS: Record<string, string> = { '+': '+', '-': '-', '−': '-', '–': '-', '—': '-', '×': '*', '*': '*', x: '*', X: '*', '÷': '/', '/': '/', ':': '/' }

/** `a op b` in a reply, calculated; null when the reply holds no such expression (or the division is not whole) */
export function readExpression(text: string): CaptchaReading | null {
  const m = /(\d{1,3})\s*([+\-−–—×*xX÷/:])\s*(\d{1,3})/.exec(text)
  if (!m) return null
  const a = parseInt(m[1], 10)
  const b = parseInt(m[3], 10)
  const op = OPS[m[2]]
  let answer: number
  if (op === '+') answer = a + b
  else if (op === '-') answer = a - b
  else if (op === '*') answer = a * b
  else if (b === 0 || a % b !== 0) return null
  else answer = a / b
  return { answer, expr: `${a}${op === '*' ? '×' : op === '/' ? '÷' : op}${b}` }
}

/** The reading of a model's reply: the expression when it gave one, else the first integer (the old way of asking). */
export function readCaptchaReply(text: string): CaptchaReading | null {
  const e = readExpression(text)
  if (e) return e
  const n = /-?\d+/.exec(text)
  return n ? { answer: parseInt(n[0], 10), expr: null } : null
}
