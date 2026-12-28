import http from 'node:http'
import { createApp } from './app.js'
import { env } from './config/env.js'
import { logger } from './config/logger.js'
import { redis } from './config/redis.js'
import { captureException, initSentry } from './config/sentry.js'
import { closeAllQueues } from './queues/index.js'
import {
  attachRealtimeRedisAdapter,
  closeRealtime,
  initRealtime,
} from './services/realtime.service.js'

async function bootstrap() {
  initSentry('medisync-api')

  const app = createApp()
  const server = http.createServer(app)
  initRealtime(server)

  try {
    await redis.connect()
    await attachRealtimeRedisAdapter()
  } catch (err) {
    logger.warn({ err }, 'Redis not reachable at startup (continuing in degraded mode)')
  }

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'MediSync API server listening')
  })

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down API server')
    server.close(async () => {
      await closeRealtime()
      await closeAllQueues()
      await redis.quit().catch(() => undefined)
      process.exit(0)
    })
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

bootstrap().catch((err) => {
  logger.fatal({ err }, 'Failed to start API server')
  captureException(err)
  process.exit(1)
})
