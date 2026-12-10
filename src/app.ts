import 'express-async-errors'
import fs from 'node:fs'
import path from 'node:path'
import cookieParser from 'cookie-parser'
import cors from 'cors'
import express from 'express'
import helmet from 'helmet'
import yaml from 'js-yaml'
import { pinoHttp } from 'pino-http'
import swaggerUi from 'swagger-ui-express'
import { env } from './config/env.js'
import { basePrisma } from './config/db.js'
import { logger } from './config/logger.js'
import { redis } from './config/redis.js'
import { errorMiddleware } from './middlewares/error.middleware.js'
import { requestIdMiddleware } from './middlewares/requestId.middleware.js'
import { AppError } from './utils/error.js'

export function createApp() {
  const app = express()

  app.set('trust proxy', 1)

  app.use(requestIdMiddleware)
  app.use(helmet())
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true,
    }),
  )
  app.use(express.json({ limit: '1mb' }))
  app.use(cookieParser())

  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId,
      autoLogging: {
        ignore: (req) => req.url === '/api/health' || req.url === '/api/ready',
      },
    }),
  )

  // Health & readiness probes
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'medisync-api', timestamp: new Date().toISOString() })
  })

  app.get('/api/ready', async (_req, res) => {
    const checks: Record<string, 'ok' | 'error'> = { postgres: 'error', redis: 'error' }
    try {
      await basePrisma.$queryRaw`SELECT 1`
      checks.postgres = 'ok'
    } catch {
      checks.postgres = 'error'
    }
    try {
      await redis.ping()
      checks.redis = 'ok'
    } catch {
      checks.redis = 'error'
    }
    const allOk = checks.postgres === 'ok' && checks.redis === 'ok'
    res.status(allOk ? 200 : 503).json({ ok: allOk, checks })
  })

  // OpenAPI spec & Swagger UI at /api/docs
  const openApiPath = path.resolve(process.cwd(), 'openapi.yaml')
  if (fs.existsSync(openApiPath)) {
    const spec = yaml.load(fs.readFileSync(openApiPath, 'utf8')) as swaggerUi.JsonObject
    app.get('/api/docs.json', (_req, res) => res.json(spec))
    app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec))
  }

  // 404 handler for unmatched API routes
  app.use((req, _res, next) => {
    next(AppError.notFound(`Route ${req.method} ${req.path} not found`))
  })

  app.use(errorMiddleware)

  return app
}
