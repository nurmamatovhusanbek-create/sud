import 'server-only'
import { PUBLIC_INSTANCE_LABEL } from '@/core/public-orders'
import { createDownloadJob } from './download-job'
import { readPdf } from './pdf-store'
import { loadOrderPdf } from './pdf-load'
import { purgeOrders } from './purged-store'
import { orderByPdfId } from './store'
import { courtOfOrder } from '@/core/order-parties'
import { partyJob, settleFree } from './party-job-real'
import { readPartySettings } from './party-settings'
import { readDownloadLanes } from './download-settings'
import { vlmQuotaBackAt } from '../billing'

type Job = ReturnType<typeof createDownloadJob>
const g = globalThis as unknown as { __sudOrderDownloadJob?: Job }

/** The one job of this server (on `globalThis`: a route bundle and the presence route must see the same one). */
export const downloadJob = (): Job =>
  (g.__sudOrderDownloadJob ??= createDownloadJob({
    load: (id, retryAuto) => loadOrderPdf(id, { retryAuto }),
    lanes: readDownloadLanes,
    has: async (id) => !!(await readPdf(id)),
    describe: async (id) => {
      const o = await orderByPdfId(id)
      return { caseNumber: o?.caseNumber ?? '', instance: o ? PUBLIC_INSTANCE_LABEL[o.instance] ?? o.instance : '' }
    },
    purge: async (id, caseNumber) => void (await purgeOrders([{ pdfId: id, caseNumber }])),
    // the captcha readers' daily quota is used up: the job waits for the time it is back instead of failing every order
    quotaBackAt: vlmQuotaBackAt,
    // «Tomonlar» after a download (the person's switch, off by default): the case's parties are settled now from what the app already holds (no request) ...
    afterSaved: async (id) => {
      if (!readPartySettings().afterDownload) return
      const o = await orderByPdfId(id)
      const court = o ? courtOfOrder(o.courtType) : null
      if (o && court) settleFree(o.caseNumber, court)
    },
    // ... and when a run ends, what still needs the sites goes on as the parties job (it is paced and stops by itself on failures, like a click on «Boshlash»)
    afterRun: () => {
      if (readPartySettings().afterDownload && !partyJob().isRunning()) partyJob().start('downloaded')
    },
  }))

export const downloadJobRunning = (): boolean => !!g.__sudOrderDownloadJob?.isRunning()
