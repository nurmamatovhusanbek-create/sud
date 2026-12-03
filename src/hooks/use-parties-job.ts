'use client'

/**
 * Qarorlar › «Tomonlar»: the parties job's state and what the database holds (lib/public-orders/party-job), read when the card is opened and polled while the job runs.
 * The job lives on the server, so this only WATCHES it. `onFinished` is called once when a run this page saw running ends.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { clearPartiesJob, getPartiesGap, getPartiesJob, getPartiesPlan, getPartiesWhy, recheckParties, setPartiesSettings, startPartiesJob, stopPartiesJob } from '@/lib/api-client'
import type { PartiesGap, PartiesPlan, PartiesView, PartiesWhy } from '@/core/order-parties'
import { usePoll } from './use-poll'

const POLL_MS = 4000

export function usePartiesJob(open: boolean, onFinished?: (v: PartiesView) => void) {
  const [view, setView] = useState<PartiesView | null>(null)
  const was = useRef('idle')
  const last = useRef('')
  const cb = useRef(onFinished)
  cb.current = onFinished

  const apply = useCallback((v: PartiesView) => {
    if (was.current === 'running' && v.state.phase !== 'running') cb.current?.(v)
    was.current = v.state.phase
    const j = JSON.stringify(v)
    if (j === last.current) return
    last.current = j
    setView(v)
  }, [])
  const refresh = useCallback(async () => {
    const r = await getPartiesJob()
    if (r.ok) apply(r.data)
  }, [apply])
  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  const running = view?.state.phase === 'running'
  usePoll(open && !!running, POLL_MS, () => void refresh())

  const start = useCallback(
    async (scope: 'downloaded' | 'all' | 'recheck'): Promise<string | null> => {
      const r = await startPartiesJob(scope)
      if (!r.ok) return r.error
      was.current = 'running'
      apply(r.data)
      return null
    },
    [apply],
  )
  const stop = useCallback(async () => {
    const r = await stopPartiesJob()
    if (r.ok) apply(r.data)
  }, [apply])
  const clear = useCallback(async () => {
    const r = await clearPartiesJob()
    if (r.ok) apply(r.data)
  }, [apply])

  // the per-company count of cases the orders show that the company's own lists do not (a count only, asked by a click)
  const [gap, setGap] = useState<PartiesGap | null>(null)
  const [gapBusy, setGapBusy] = useState(false)
  const [gapError, setGapError] = useState('')
  const countGap = useCallback(async () => {
    setGapBusy(true)
    const r = await getPartiesGap()
    setGapBusy(false)
    if (r.ok) {
      setGap(r.data)
      setGapError('')
    } else setGapError(r.error)
  }, [])

  // «Qayta tekshirish»: the names that found nothing or could not be chosen are marked and a run over exactly those cases starts
  const [recheckBusy, setRecheckBusy] = useState(false)
  const [recheckNote, setRecheckNote] = useState('')
  const recheck = useCallback(async (): Promise<string | null> => {
    setRecheckBusy(true)
    const r = await recheckParties()
    setRecheckBusy(false)
    if (!r.ok) return r.error
    apply(r.data)
    const c = r.data.recheck
    if (c?.started) was.current = 'running'
    setRecheckNote(c ? (c.cases > 0 ? `${c.cases.toLocaleString('fr-FR')} ta ish (${c.names.toLocaleString('fr-FR')} ta nom) qayta tekshirilmoqda${c.started ? '' : ': ishga tushmadi, «Boshlash» ni bosing'}.` : 'Qayta tekshiriladigan ish yoʻq: STIRsiz kompaniya topilmadi.') : '')
    return null
  }, [apply])

  // why the companies have no confirmed STIR (a count over the database, asked by a click)
  const [why, setWhy] = useState<PartiesWhy | null>(null)
  const [whyBusy, setWhyBusy] = useState(false)
  const [whyError, setWhyError] = useState('')
  const countWhy = useCallback(async () => {
    setWhyBusy(true)
    const r = await getPartiesWhy()
    setWhyBusy(false)
    if (r.ok) {
      setWhy(r.data)
      setWhyError('')
    } else setWhyError(r.error)
  }, [])

  // what a run would cost, counted before it starts (a local read, asked by a click)
  const [plan, setPlan] = useState<PartiesPlan | null>(null)
  const [planBusy, setPlanBusy] = useState(false)
  const [planError, setPlanError] = useState('')
  const countPlan = useCallback(async (scope: 'downloaded' | 'all') => {
    setPlanBusy(true)
    const r = await getPartiesPlan(scope)
    setPlanBusy(false)
    if (r.ok) {
      setPlan(r.data)
      setPlanError('')
    } else setPlanError(r.error)
  }, [])

  // the person's switch «settle after each download»
  const save = useCallback(
    async (patch: { afterDownload?: boolean; lanes?: number }): Promise<string | null> => {
      const r = await setPartiesSettings(patch)
      if (!r.ok) return r.error
      apply(r.data)
      return null
    },
    [apply],
  )
  const setAfterDownload = useCallback((on: boolean) => save({ afterDownload: on }), [save])
  // how many orginfo lanes the NEXT run uses (the plan below is counted again with it)
  const setLanes = useCallback(
    async (lanes: number): Promise<string | null> => {
      const err = await save({ lanes })
      if (!err) setPlan(null)
      return err
    },
    [save],
  )
  return { view, running, start, stop, clear, gap, gapBusy, gapError, countGap, recheck, recheckBusy, recheckNote, why, whyBusy, whyError, countWhy, plan, planBusy, planError, countPlan, setAfterDownload, setLanes }
}
