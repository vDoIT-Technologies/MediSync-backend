import { logger } from './config/logger.js'
import { createBullMQConnection } from './config/redis.js'
import { captureException, initSentry } from './config/sentry.js'
import { createAuditProcessor } from './modules/audit/audit.service.js'
import { QUEUE_NAMES, closeAllQueues, createQueueWorkers } from './queues/index.js'

/**
 * BullMQ Worker entrypoint (BE-001 / BE-005).
 * Runs background queues: notifications, reminders (delayed), pdf, webhooks, audit.
 * Feature modules register concrete processors in createQueueWorkers().
 */
async function startWorker() {
  initSentry('medisync-worker')

  const healthConnection = createBullMQConnection()
  await healthConnection.ping()

  const workers = createQueueWorkers({
    [QUEUE_NAMES.AUDIT]: createAuditProcessor(),
  })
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
