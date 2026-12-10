import { logger } from './config/logger.js'
import { createBullMQConnection } from './config/redis.js'

/**
 * BullMQ Worker entrypoint (BE-001 / BE-005).
 * Runs background queues: notifications, reminders, pdf, webhooks, audit, cleanup.
 * Workers will be registered as each feature module is implemented.
 */
async function startWorker() {
  const connection = createBullMQConnection()
  await connection.ping()
  logger.info('MediSync BullMQ worker connected to Redis and ready')

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down BullMQ worker')
    await connection.quit().catch(() => undefined)
    process.exit(0)
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

startWorker().catch((err) => {
  logger.fatal({ err }, 'Failed to start BullMQ worker')
  process.exit(1)
})
