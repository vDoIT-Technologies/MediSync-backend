import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '../../config/db.js'
import { env } from '../../config/env.js'
import { logger } from '../../config/logger.js'
import { redis } from '../../config/redis.js'
import { enqueueAudit, enqueueNotification } from '../../queues/index.js'
import { emitSessionLogout as defaultEmitSessionLogout } from '../../services/realtime.service.js'
import { AppError } from '../../utils/error.js'
import type { PatientOtpInput, PatientVerifyOtpInput } from './patientAuth.schemas.js'
import { signPatientAccessToken } from '../auth/jwt.js'

export const PATIENT_REFRESH_COOKIE = 'ms_patient_rt'
export const PATIENT_SESSION_TTL_MS = env.JWT_REFRESH_TTL_HOURS * 3600_000

const OTP_TTL_SEC = 5 * 60
const OTP_SEND_WINDOW_SEC = 10 * 60
const OTP_MAX_SENDS = 3
const OTP_MAX_ATTEMPTS = 5

export interface OtpRecord {
  codeHash: string
  attempts: number
}

export interface PatientRefreshRecord {
  phone: string
  clinicId: string
  familyId: string
  revokedAt: number | null
  expiresAt: number
}

export interface PatientSessionStore {
  incrementSendCount(phone: string, windowSec: number): Promise<number>
  saveOtp(clinicId: string, phone: string, record: OtpRecord, ttlSec: number): Promise<void>
  getOtp(clinicId: string, phone: string): Promise<OtpRecord | null>
  updateOtpAttempts(clinicId: string, phone: string, record: OtpRecord, ttlSec: number): Promise<void>
  deleteOtp(clinicId: string, phone: string): Promise<void>
  saveRefreshToken(tokenHash: string, record: PatientRefreshRecord, ttlSec: number): Promise<void>
  getRefreshToken(tokenHash: string): Promise<PatientRefreshRecord | null>
  revokeRefreshToken(tokenHash: string): Promise<void>
  revokeFamily(familyId: string): Promise<void>
}

export interface PatientDto {
  id: string
  clinicId: string
  name: string
  phone: string
  dob: string | null
  ageYears: number | null
  gender: string
  bloodGroup: string | null
  email: string | null
  abhaId: string | null
  lastVisitAt: Date | null
}

export interface PatientSessionBody {
  accessToken: string
  phone: string
  clinicId: string
  patients: PatientDto[]
  activePatientId: string
}

export interface PatientAuthMeta {
  ip?: string
  requestId?: string
}

export interface PatientAuthDeps {
  store?: PatientSessionStore
  generateOtp?: () => string
  emitSessionLogout?: (userId: string) => void
  sendOtpNotification?: (params: {
    clinicId: string
    clinicName: string
    phone: string
    code: string
    fallbackEmail: string | null
    patientId: string | null
  }) => Promise<void>
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function hashOtpCode(clinicId: string, phone: string, code: string): string {
  return createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update(`${clinicId}:${phone}:${code}`)
    .digest('hex')
}

function otpMatches(clinicId: string, phone: string, code: string, expectedHash: string): boolean {
  const actualBuf = Buffer.from(hashOtpCode(clinicId, phone, code), 'hex')
  const expectedBuf = Buffer.from(expectedHash, 'hex')
  if (actualBuf.length !== expectedBuf.length) return false
  return timingSafeEqual(actualBuf, expectedBuf)
}

function generateOpaqueRefreshToken(): string {
  return `prt_${randomBytes(32).toString('base64url')}`
}

/**
 * In-memory fallback store for tests or degraded dev mode when Redis is not connected.
 */
export function createMemoryPatientStore(): PatientSessionStore {
  const sendCounts = new Map<string, { count: number; expiresAt: number }>()
  const otps = new Map<string, { record: OtpRecord; expiresAt: number }>()
  const refreshTokens = new Map<string, PatientRefreshRecord>()
  const familyTokens = new Map<string, Set<string>>()

  const otpKey = (clinicId: string, phone: string) => `${clinicId}:${phone}`

  return {
    async incrementSendCount(phone, windowSec) {
      const now = Date.now()
      const current = sendCounts.get(phone)
      if (!current || current.expiresAt <= now) {
        sendCounts.set(phone, { count: 1, expiresAt: now + windowSec * 1000 })
        return 1
      }
      current.count += 1
      return current.count
    },
    async saveOtp(clinicId, phone, record, ttlSec) {
      otps.set(otpKey(clinicId, phone), { record: { ...record }, expiresAt: Date.now() + ttlSec * 1000 })
    },
    async getOtp(clinicId, phone) {
      const entry = otps.get(otpKey(clinicId, phone))
      if (!entry || entry.expiresAt <= Date.now()) {
        otps.delete(otpKey(clinicId, phone))
        return null
      }
      return { ...entry.record }
    },
    async updateOtpAttempts(clinicId, phone, record, ttlSec) {
      const key = otpKey(clinicId, phone)
      const entry = otps.get(key)
      const expiresAt = entry ? entry.expiresAt : Date.now() + ttlSec * 1000
      otps.set(key, { record: { ...record }, expiresAt })
    },
    async deleteOtp(clinicId, phone) {
      otps.delete(otpKey(clinicId, phone))
    },
    async saveRefreshToken(tokenHash, record) {
      refreshTokens.set(tokenHash, { ...record })
      const set = familyTokens.get(record.familyId) ?? new Set<string>()
      set.add(tokenHash)
      familyTokens.set(record.familyId, set)
    },
    async getRefreshToken(tokenHash) {
      const rec = refreshTokens.get(tokenHash)
      if (!rec) return null
      if (rec.expiresAt <= Date.now() && rec.revokedAt === null) {
        refreshTokens.delete(tokenHash)
        return null
      }
      return { ...rec }
    },
    async revokeRefreshToken(tokenHash) {
      const rec = refreshTokens.get(tokenHash)
      if (rec && rec.revokedAt === null) {
        rec.revokedAt = Date.now()
      }
    },
    async revokeFamily(familyId) {
      const hashes = familyTokens.get(familyId)
      if (!hashes) return
      const now = Date.now()
      for (const h of hashes) {
        const rec = refreshTokens.get(h)
        if (rec && rec.revokedAt === null) {
          rec.revokedAt = now
        }
      }
    },
  }
}

const memoryFallbackStore = createMemoryPatientStore()

function createRedisPatientStore(): PatientSessionStore {
  const sendKey = (phone: string) => `patient_otp_rl:${sha256Hex(phone).slice(0, 32)}`
  const otpKey = (clinicId: string, phone: string) => `patient_otp:${clinicId}:${phone}`
  const rtKey = (tokenHash: string) => `patient_rt:${tokenHash}`
  const familyKey = (familyId: string) => `patient_rt_family:${familyId}`

  const useFallback = () => redis.status !== 'ready'

  return {
    async incrementSendCount(phone, windowSec) {
      if (useFallback()) return memoryFallbackStore.incrementSendCount(phone, windowSec)
      const key = sendKey(phone)
      const count = await redis.incr(key)
      if (count === 1) {
        await redis.expire(key, windowSec)
      }
      return count
    },
    async saveOtp(clinicId, phone, record, ttlSec) {
      if (useFallback()) return memoryFallbackStore.saveOtp(clinicId, phone, record, ttlSec)
      await redis.set(otpKey(clinicId, phone), JSON.stringify(record), 'EX', ttlSec)
    },
    async getOtp(clinicId, phone) {
      if (useFallback()) return memoryFallbackStore.getOtp(clinicId, phone)
      const raw = await redis.get(otpKey(clinicId, phone))
      if (!raw) return null
      return JSON.parse(raw) as OtpRecord
    },
    async updateOtpAttempts(clinicId, phone, record, ttlSec) {
      if (useFallback()) return memoryFallbackStore.updateOtpAttempts(clinicId, phone, record, ttlSec)
      const key = otpKey(clinicId, phone)
      const remaining = await redis.ttl(key)
      const ex = remaining > 0 ? remaining : ttlSec
      await redis.set(key, JSON.stringify(record), 'EX', ex)
    },
    async deleteOtp(clinicId, phone) {
      if (useFallback()) return memoryFallbackStore.deleteOtp(clinicId, phone)
      await redis.del(otpKey(clinicId, phone))
    },
    async saveRefreshToken(tokenHash, record, ttlSec) {
      if (useFallback()) return memoryFallbackStore.saveRefreshToken(tokenHash, record, ttlSec)
      const fKey = familyKey(record.familyId)
      await redis
        .multi()
        .set(rtKey(tokenHash), JSON.stringify(record), 'EX', ttlSec)
        .sadd(fKey, tokenHash)
        .expire(fKey, ttlSec)
        .exec()
    },
    async getRefreshToken(tokenHash) {
      if (useFallback()) return memoryFallbackStore.getRefreshToken(tokenHash)
      const raw = await redis.get(rtKey(tokenHash))
      if (!raw) return null
      return JSON.parse(raw) as PatientRefreshRecord
    },
    async revokeRefreshToken(tokenHash) {
      if (useFallback()) return memoryFallbackStore.revokeRefreshToken(tokenHash)
      const key = rtKey(tokenHash)
      const raw = await redis.get(key)
      if (!raw) return
      const rec = JSON.parse(raw) as PatientRefreshRecord
      rec.revokedAt = Date.now()
      const ttl = await redis.ttl(key)
      await redis.set(key, JSON.stringify(rec), 'EX', ttl > 0 ? ttl : 3600)
    },
    async revokeFamily(familyId) {
      if (useFallback()) return memoryFallbackStore.revokeFamily(familyId)
      const fKey = familyKey(familyId)
      const hashes = await redis.smembers(fKey)
      const now = Date.now()
      for (const h of hashes) {
        const key = rtKey(h)
        const raw = await redis.get(key)
        if (!raw) continue
        const rec = JSON.parse(raw) as PatientRefreshRecord
        if (rec.revokedAt === null) {
          rec.revokedAt = now
          const ttl = await redis.ttl(key)
          await redis.set(key, JSON.stringify(rec), 'EX', ttl > 0 ? ttl : 3600)
        }
      }
    },
  }
}

function recordPatientAudit(data: {
  clinicId?: string
  actorPhone: string
  action: string
  patientId?: string
  meta?: PatientAuthMeta
}) {
  enqueueAudit({
    clinicId: data.clinicId,
    actorPhone: data.actorPhone,
    actorRole: 'patient',
    action: data.action,
    resourceType: 'auth',
    resourceId: data.patientId ?? data.actorPhone,
    patientId: data.patientId,
    ip: data.meta?.ip,
    requestId: data.meta?.requestId,
  }).catch(() => undefined)
}

export function createPatientAuthService(
  db: PrismaClient = defaultPrisma as unknown as PrismaClient,
  deps: PatientAuthDeps = {},
) {
  const store = deps.store ?? createRedisPatientStore()
  const generateOtp = deps.generateOtp ?? (() => String(randomInt(100000, 1_000_000)))
  const emitSessionLogout =
    deps.emitSessionLogout ?? ((userId: string) => defaultEmitSessionLogout(userId, 'patient'))

  const defaultSendOtpNotification: NonNullable<PatientAuthDeps['sendOtpNotification']> = async ({
    clinicId,
    clinicName,
    phone,
    code,
    fallbackEmail,
    patientId,
  }) => {
    const text = `${code} is your ${clinicName} verification code. It expires in 5 minutes. Do not share it.`
    const showOtp = env.NODE_ENV !== 'production'

    await db.notification
      .create({
        data: {
          clinicId,
          patientId,
          channel: 'whatsapp',
          recipient: phone,
          template: 'login_otp',
          text,
          otp: showOtp ? code : null,
          status: 'sent',
          sentAt: new Date(),
        },
      })
      .catch((err: unknown) => {
        logger.warn({ err, clinicId }, 'Failed to persist OTP notification row')
      })

    if (fallbackEmail) {
      await db.notification
        .create({
          data: {
            clinicId,
            patientId,
            channel: 'email',
            recipient: fallbackEmail,
            template: 'login_otp',
            text,
            otp: showOtp ? code : null,
            status: 'queued',
          },
        })
        .catch(() => undefined)
    }

    await enqueueNotification({
      clinicId,
      template: 'login_otp',
      channels: fallbackEmail ? ['whatsapp', 'email'] : ['whatsapp'],
      recipientType: 'patient',
      recipientId: patientId ?? phone,
      vars: {
        phone,
        clinicName,
        expiresInMinutes: Math.round(OTP_TTL_SEC / 60),
      },
    }).catch((err: unknown) => {
      logger.warn({ err, clinicId }, 'Failed to enqueue OTP notification job')
    })
  }

  const sendOtpNotification = deps.sendOtpNotification ?? defaultSendOtpNotification

  async function findActiveClinicBySlug(slug: string) {
    const clinic = await db.clinic.findUnique({ where: { slug } })
    if (!clinic || !clinic.onboardingDone) {
      throw AppError.notFound('Clinic not found', 'NOT_FOUND')
    }
    return clinic
  }

  async function listFamilyPatients(clinicId: string, phone: string): Promise<PatientDto[]> {
    const rows = await db.patient.findMany({
      where: { clinicId, phone },
      orderBy: { createdAt: 'asc' },
    })

    return rows.map((p) => ({
      id: p.id,
      clinicId: p.clinicId,
      name: p.name,
      phone: p.phone,
      dob: p.dob,
      ageYears: p.ageYears,
      gender: p.gender,
      bloodGroup: p.bloodGroup,
      email: p.email,
      abhaId: p.abhaId,
      lastVisitAt: p.lastVisitAt,
    }))
  }

  async function buildSessionPayload(
    phone: string,
    clinicId: string,
    accessToken: string,
  ): Promise<PatientSessionBody> {
    const patients = await listFamilyPatients(clinicId, phone)
    return {
      accessToken,
      phone,
      clinicId,
      patients,
      activePatientId: patients[0]?.id ?? '',
    }
  }

  async function sendOtp(input: PatientOtpInput): Promise<void> {
    const clinic = await findActiveClinicBySlug(input.clinicSlug)

    const sendCount = await store.incrementSendCount(input.phone, OTP_SEND_WINDOW_SEC)
    if (sendCount > OTP_MAX_SENDS) {
      throw AppError.tooManyRequests(
        'Too many code requests. Please wait a few minutes.',
        'TOO_MANY_ATTEMPTS',
      )
    }

    const code = generateOtp()
    const codeHash = hashOtpCode(clinic.id, input.phone, code)
    await store.saveOtp(clinic.id, input.phone, { codeHash, attempts: 0 }, OTP_TTL_SEC)

    const existingPatients = await db.patient.findMany({
      where: { clinicId: clinic.id, phone: input.phone },
      orderBy: { createdAt: 'asc' },
      select: { id: true, email: true },
    })
    const primaryPatient = existingPatients[0] ?? null
    const fallbackEmail = existingPatients.find((p) => p.email)?.email ?? null

    await sendOtpNotification({
      clinicId: clinic.id,
      clinicName: clinic.name,
      phone: input.phone,
      code,
      fallbackEmail,
      patientId: primaryPatient?.id ?? null,
    })
  }

  async function verifyOtp(
    input: PatientVerifyOtpInput,
    meta: PatientAuthMeta = {},
  ): Promise<{ body: PatientSessionBody; refreshToken: string }> {
    const clinic = await findActiveClinicBySlug(input.clinicSlug)
    const record = await store.getOtp(clinic.id, input.phone)

    if (!record) {
      throw AppError.badRequest('Code expired', undefined, 'OTP_EXPIRED')
    }

    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      await store.deleteOtp(clinic.id, input.phone)
      throw AppError.tooManyRequests(
        'Too many wrong attempts. Please request a new code.',
        'TOO_MANY_ATTEMPTS',
      )
    }

    if (!otpMatches(clinic.id, input.phone, input.code, record.codeHash)) {
      const nextAttempts = record.attempts + 1
      if (nextAttempts >= OTP_MAX_ATTEMPTS) {
        await store.deleteOtp(clinic.id, input.phone)
        throw AppError.tooManyRequests(
          'Too many wrong attempts. Please request a new code.',
          'TOO_MANY_ATTEMPTS',
        )
      }
      await store.updateOtpAttempts(
        clinic.id,
        input.phone,
        { codeHash: record.codeHash, attempts: nextAttempts },
        OTP_TTL_SEC,
      )
      throw AppError.badRequest('Invalid code', undefined, 'INVALID_OTP')
    }

    await store.deleteOtp(clinic.id, input.phone)

    const refreshToken = generateOpaqueRefreshToken()
    const expiresAt = Date.now() + PATIENT_SESSION_TTL_MS
    const ttlSec = Math.max(1, Math.floor(PATIENT_SESSION_TTL_MS / 1000))

    await store.saveRefreshToken(
      sha256Hex(refreshToken),
      {
        phone: input.phone,
        clinicId: clinic.id,
        familyId: randomUUID(),
        revokedAt: null,
        expiresAt,
      },
      ttlSec,
    )

    const accessToken = signPatientAccessToken({
      phone: input.phone,
      clinicId: clinic.id,
    })

    const body = await buildSessionPayload(input.phone, clinic.id, accessToken)

    recordPatientAudit({
      clinicId: clinic.id,
      actorPhone: input.phone,
      action: 'login',
      patientId: body.activePatientId || undefined,
      meta,
    })

    return { body, refreshToken }
  }

  async function refreshSession(
    rawRefreshToken: string | undefined,
  ): Promise<{ body: PatientSessionBody; refreshToken: string }> {
    if (!rawRefreshToken) {
      throw AppError.unauthorized('No session', 'UNAUTHENTICATED')
    }

    const tokenHash = sha256Hex(rawRefreshToken)
    const existing = await store.getRefreshToken(tokenHash)
    if (!existing) {
      throw AppError.unauthorized('No session', 'UNAUTHENTICATED')
    }

    if (existing.revokedAt !== null) {
      await store.revokeFamily(existing.familyId)
      logger.warn(
        { clinicId: existing.clinicId, familyId: existing.familyId },
        'Patient refresh token reuse detected; revoked session family',
      )
      throw AppError.unauthorized('Session revoked due to token reuse', 'UNAUTHENTICATED')
    }

    const remainingMs = existing.expiresAt - Date.now()
    if (remainingMs <= 0) {
      await store.revokeRefreshToken(tokenHash)
      throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
    }

    await store.revokeRefreshToken(tokenHash)

    const newRefreshToken = generateOpaqueRefreshToken()
    await store.saveRefreshToken(
      sha256Hex(newRefreshToken),
      {
        phone: existing.phone,
        clinicId: existing.clinicId,
        familyId: existing.familyId,
        revokedAt: null,
        expiresAt: existing.expiresAt,
      },
      Math.max(1, Math.floor(remainingMs / 1000)),
    )

    const accessToken = signPatientAccessToken({
      phone: existing.phone,
      clinicId: existing.clinicId,
    })

    const body = await buildSessionPayload(existing.phone, existing.clinicId, accessToken)
    return { body, refreshToken: newRefreshToken }
  }

  async function logout(
    rawRefreshToken: string | undefined,
    meta: PatientAuthMeta = {},
  ): Promise<void> {
    if (!rawRefreshToken) return
    const tokenHash = sha256Hex(rawRefreshToken)
    const existing = await store.getRefreshToken(tokenHash)
    await store.revokeRefreshToken(tokenHash)

    if (existing) {
      emitSessionLogout(existing.phone)
      recordPatientAudit({
        clinicId: existing.clinicId,
        actorPhone: existing.phone,
        action: 'logout',
        meta,
      })
    }
  }

  return {
    sendOtp,
    verifyOtp,
    refreshSession,
    logout,
  }
}

export const patientAuthService = createPatientAuthService()
