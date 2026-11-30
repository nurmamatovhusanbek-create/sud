/**
 * Runs once when the server starts. It only starts four timers, Kuzatuv's (lib/watch), the automatic backup's (lib/auto-backup), the bot link's (lib/bot-link) and the download schedule's (lib/public-orders/download-schedule); each does nothing until the operator
 * switches its setting on (Settings › Telegram; the schedule: Qarorlar › «Avtomatik yuklash jadvali»). Node runtime only: the edge runtime has no database and no timers worth having.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { retireStaleSnapshotsOnce } = await import('./lib/snapshot-migrate')
  retireStaleSnapshotsOnce()
  const { startWatchScheduler } = await import('./lib/watch')
  startWatchScheduler()
  const { startAutoBackup } = await import('./lib/auto-backup')
  startAutoBackup()
  const { startBotLink } = await import('./lib/bot-link')
  startBotLink()
  const { startDownloadSchedule } = await import('./lib/public-orders/download-schedule-real')
  startDownloadSchedule()
}
