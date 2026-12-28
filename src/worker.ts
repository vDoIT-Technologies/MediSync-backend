import { logger } from './config/logger.js'
import { createBullMQConnection } from './config/redis.js'
import { captureException, initSentry } from './config/sentry.js'
import {
  markExpiredNoShows,
  releaseExpiredHolds,
} from './modules/appointments/appointments.service.js'
import { createAuditProcessor } from './modules/audit/audit.service.js'
import { cleanupOrphanPendingFiles } from './modules/files/files.service.js'
import {
  QUEUE_NAMES,
  closeAllQueues,
  createQueueWorkers,
  getRemindersQueue,
} from './queues/index.js'

/**
 * BullMQ Worker entrypoint (BE-001 / BE-005 / BE-019 / BE-057).
 * Runs background queues: notifications, reminders (delayed + scheduled sweeps), pdf, webhooks, audit.
 */
async function startWorker() {
  initSentry('medisync-worker')

  const healthConnection = createBullMQConnection()
  await healthConnection.ping()

  const workers = createQueueWorkers({
    [QUEUE_NAMES.AUDIT]: createAuditProcessor(),
    [QUEUE_NAMES.REMINDERS]: async (job) => {
      if (job.name === 'sweep:no-shows') {
        const count = await markExpiredNoShows(30)
        if (count > 0) logger.info({ count }, 'Marked expired appointments as no_show')
        return
      }
      if (job.name === 'sweep:holds') {
        const count = await releaseExpiredHolds()
        if (count > 0) logger.info({ count }, 'Released expired slot holds')
        return
      }
      if (job.name === 'sweep:orphan-files') {
        const count = await cleanupOrphanPendingFiles(24)
        if (count > 0) logger.info({ count }, 'Cleaned up unattached pending files')
        return
      }
    },
  })

  const remindersQueue = getRemindersQueue()
  await Promise.all([
    remindersQueue.upsertJobScheduler('sweep-no-shows', { every: 15 * 60_000 }, { name: 'sweep:no-shows' }),
    remindersQueue.upsertJobScheduler('sweep-holds', { every: 60_000 }, { name: 'sweep:holds' }),
    remindersQueue.upsertJobScheduler(
      'sweep-orphan-files',
      { every: 60 * 60_000 },
      { name: 'sweep:orphan-files' },
    ),
  ])
  logger.info(
    { queues: Object.values(QUEUE_NAMES) },
    'MediSync BullMQ workers connected to Redis and ready',
  )

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down BullMQ workers')
    await Promise.all(workers.map((worker) => worker.close().catch(() => undefined)))
    await closeAllQueues()
    await healthConnection.quit().catch(() => undefined)
    process.exit(0)
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

startWorker().catch((err) => {
  logger.fatal({ err }, 'Failed to start BullMQ worker')
  captureException(err)
  process.exit(1)
})
