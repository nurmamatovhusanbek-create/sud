import { guard } from '@/server/middleware'
import { exportPictures } from '@/lib/captcha-test'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/settings/captcha-export → captcha-pictures.jsonl.gz: this computer's picture base (every picture the site accepted an answer for, with the answer and the expression), a
 * download for the operator's own use (a test by hand, training a reader, handing it over). Nothing personal is in it.
 */
export const GET = guard(async () => {
  const stamp = new Date().toISOString().slice(0, 10)
  return new Response(exportPictures(), { headers: { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="captcha-pictures-${stamp}.jsonl.gz"`, 'Cache-Control': 'no-store' } })
}, { rateLimit: false })
