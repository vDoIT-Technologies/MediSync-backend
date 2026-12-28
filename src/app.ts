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
import { checkS3Health, type DependencyCheckStatus } from './config/s3.js'
import { errorMiddleware } from './middlewares/error.middleware.js'
import { requestIdMiddleware } from './middlewares/requestId.middleware.js'
import {
  appointmentsRouter,
  walkInRouter,
} from './modules/appointments/appointments.routes.js'
import { auditRouter } from './modules/audit/audit.routes.js'
import { authRouter } from './modules/auth/auth.routes.js'
import { callsRouter } from './modules/calls/calls.routes.js'
import { patientChatRouter, publicChatRouter } from './modules/chat/chat.routes.js'
import { clinicRouter } from './modules/clinic/clinic.routes.js'
import { doctorsRouter } from './modules/doctors/doctors.routes.js'
import { filesRouter, publicFilesRouter } from './modules/files/files.routes.js'
import { patientAuthRouter } from './modules/patientAuth/patientAuth.routes.js'
import { patientsRouter } from './modules/patients/patients.routes.js'
import {
  patientBookingRouter,
  publicClinicsRouter,
} from './modules/publicBooking/publicBooking.routes.js'
import { schedulesRouter } from './modules/schedules/schedules.routes.js'
import { slotsRouter } from './modules/slots/slots.routes.js'
import { staffRouter } from './modules/staff/staff.routes.js'
import { AppError } from './utils/error.js'

export interface ReadinessProbes {
  checkPostgres: () => Promise<boolean>
  checkRedis: () => Promise<boolean>
  checkS3: () => Promise<DependencyCheckStatus>
}

export interface CreateAppOptions {
  probes?: Partial<ReadinessProbes>
}

const APP_VERSION = process.env.npm_package_version ?? '1.0.0'

const defaultProbes: ReadinessProbes = {
  checkPostgres: async () => {
    try {
      await basePrisma.$queryRaw`SELECT 1`
      return true
    } catch {
      return false
    }
  },
  checkRedis: async () => {
    try {
      await redis.ping()
      return true
    } catch {
      return false
    }
  },
  checkS3: () => checkS3Health(),
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express()
  const probes: ReadinessProbes = {
    ...defaultProbes,
    ...options.probes,
  }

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
    res.json({
      ok: true,
      status: 'ok',
      service: 'medisync-api',
      version: APP_VERSION,
      timestamp: new Date().toISOString(),
    })
  })

  app.get('/api/ready', async (_req, res) => {
    const [pgOk, redisOk, s3Status] = await Promise.all([
      probes.checkPostgres(),
      probes.checkRedis(),
      probes.checkS3(),
    ])

    const checks: {
      postgres: 'ok' | 'error'
      redis: 'ok' | 'error'
      s3: DependencyCheckStatus
    } = {
      postgres: pgOk ? 'ok' : 'error',
      redis: redisOk ? 'ok' : 'error',
      s3: s3Status,
    }

    const allOk = checks.postgres === 'ok' && checks.redis === 'ok' && checks.s3 !== 'error'
    res.status(allOk ? 200 : 503).json({
      ok: allOk,
      status: allOk ? 'ok' : 'degraded',
      checks,
    })
  })

  // Feature routes
  app.use('/api/auth', authRouter)
  app.use('/api/calls', callsRouter)
  app.use('/api/patient/auth', patientAuthRouter)
  app.use('/api/patient', patientBookingRouter)
  app.use('/api/patient', patientChatRouter)
  app.use('/api/audit-logs', auditRouter)
  app.use('/api/clinic', clinicRouter)
  app.use('/api/doctors', doctorsRouter)
  app.use('/api/doctors', schedulesRouter)
  app.use('/api/slots', slotsRouter)
  app.use('/api/appointments', appointmentsRouter)
  app.use('/api/walk-in', walkInRouter)
  app.use('/api/patients', patientsRouter)
  app.use('/api/files', filesRouter)
  app.use('/api/public/files', publicFilesRouter)
  app.use('/api/public/clinics', publicClinicsRouter)
  app.use('/api/public/clinics', publicChatRouter)
  app.use('/api/staff', staffRouter)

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
