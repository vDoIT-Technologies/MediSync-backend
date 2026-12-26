import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { PrismaClient, Role, UserStatus } from '@prisma/client'
import argon2 from 'argon2'
import { prisma as defaultPrisma } from '../../config/db.js'
import { env } from '../../config/env.js'
import { logger } from '../../config/logger.js'
import { enqueueAudit, enqueueNotification } from '../../queues/index.js'
import { emitSessionLogout as defaultEmitSessionLogout } from '../../services/realtime.service.js'
import { AppError } from '../../utils/error.js'
import { slugifyClinicName } from '../clinic/clinic.schemas.js'
import type {
  AcceptInviteInput,
  ForgotPasswordInput,
  LoginInput,
  ResetPasswordInput,
  SignupInput,
  TwoFactorChallengeInput,
  TwoFactorVerifyInput,
  UnlockInput,
} from './auth.schemas.js'
import { signStaffAccessToken } from './jwt.js'
import { getPermissionsForRole, type Permission } from './permissions.js'
import {
  buildOtpAuthUri,
  generateBackupCodes,
  generateTotpSecret,
  normalizeBackupCode,
  verifyTotpCode,
} from './totp.js'

export const STAFF_REFRESH_COOKIE = 'ms_staff_rt'

const CHALLENGE_TTL_MS = 10 * 60_000
const PASSWORD_RESET_TTL_MS = 30 * 60_000
const MAX_STAFF_SESSION_HOURS = 12
const MAX_FAILED_ATTEMPTS = 5
const LOCKOUT_DURATION_MS = 15 * 60_000
const BACKUP_CODE_COUNT = 10

export const STAFF_SESSION_TTL_MS =
  Math.min(env.JWT_REFRESH_TTL_HOURS, MAX_STAFF_SESSION_HOURS) * 3600_000

export interface StaffSessionDto {
  id: string
  userAgent: string | null
  ip: string | null
  createdAt: Date
  lastUsedAt: Date
  expiresAt: Date
  current: boolean
}

export interface AuthServiceDeps {
  emitSessionLogout?: (userId: string) => void
  sendResetEmail?: (params: {
    user: { id: string; clinicId: string | null; name: string; email: string }
    resetUrl: string
    expiresInMinutes: number
  }) => Promise<void>
}

export interface StaffUserDto {
  id: string
  clinicId: string | null
  name: string
  email: string
  role: Role
  doctorId: string | null
  twoFactorEnabled: boolean
  status: UserStatus
  permissions: Permission[]
}

export interface SessionMeta {
  ip?: string
  userAgent?: string
  requestId?: string
}

export type LoginResponseDto =
  | {
      accessToken: string
      user: StaffUserDto
    }
  | {
      twoFactorRequired: true
      challengeId: string
    }
  | {
      twoFactorSetupRequired: true
      challengeId: string
    }

interface UserWithDoctor {
  id: string
  clinicId: string | null
  name: string
  email: string
  passwordHash: string | null
  role: Role
  twoFactorEnabled: boolean
  totpSecretEnc: string | null
  status: UserStatus
  failedAttempts: number
  lockedUntil: Date | null
  doctor: { id: string } | null
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function generateOpaqueRefreshToken(): string {
  return `rt_${randomBytes(32).toString('base64url')}`
}

export function requiresTwoFactor(role: Role, twoFactorEnabled: boolean): boolean {
  return twoFactorEnabled || role === 'admin' || role === 'doctor' || role === 'superadmin'
}

export function toStaffUserDto(user: {
  id: string
  clinicId: string | null
  name: string
  email: string
  role: Role
  twoFactorEnabled: boolean
  status: UserStatus
  doctor?: { id: string } | null
}): StaffUserDto {
  const doctorId = user.doctor?.id ?? null
  const permissions = getPermissionsForRole(user.role)
  // Admins who also practise as doctors receive clinical permissions automatically.
  if (user.role === 'admin' && doctorId) {
    if (!permissions.includes('visit.write')) permissions.push('visit.write')
    if (!permissions.includes('prescription.write')) permissions.push('prescription.write')
  }

  return {
    id: user.id,
    clinicId: user.clinicId,
    name: user.name,
    email: user.email,
    role: user.role,
    doctorId,
    twoFactorEnabled: user.twoFactorEnabled,
    status: user.status,
    permissions,
  }
}

function recordAudit(data: {
  clinicId?: string | null
  actorId?: string
  actorRole?: string
  action: string
  resourceId?: string
  meta?: SessionMeta
}) {
  enqueueAudit({
    clinicId: data.clinicId ?? undefined,
    actorId: data.actorId,
    actorRole: data.actorRole,
    action: data.action,
    resourceType: 'auth',
    resourceId: data.resourceId,
    requestId: data.meta?.requestId,
    ip: data.meta?.ip,
  }).catch(() => undefined)
}

function buildResetUrl(rawToken: string): string {
  const baseUrl = env.APP_URL.replace(/\/+$/, '')
  return `${baseUrl}/auth/reset/${encodeURIComponent(rawToken)}`
}

async function defaultSendResetEmail(params: {
  user: { id: string; clinicId: string | null; name: string; email: string }
  resetUrl: string
  expiresInMinutes: number
}): Promise<void> {
  await enqueueNotification({
    clinicId: params.user.clinicId ?? undefined,
    template: 'password_reset',
    channels: ['email'],
    recipientType: 'staff',
    recipientId: params.user.id,
    vars: {
      name: params.user.name,
      email: params.user.email,
      resetUrl: params.resetUrl,
      expiresInMinutes: params.expiresInMinutes,
    },
  })
}

export function createAuthService(
  db: PrismaClient = defaultPrisma as unknown as PrismaClient,
  deps: AuthServiceDeps = {},
) {
  const emitSessionLogout =
    deps.emitSessionLogout ?? ((userId: string) => defaultEmitSessionLogout(userId, 'staff'))
  const sendResetEmail = deps.sendResetEmail ?? defaultSendResetEmail

  async function revokeAllSessions(
    userId: string,
    meta: SessionMeta = {},
    auditAction = 'auth.sessions_revoked_all',
  ): Promise<number> {
    const now = new Date()
    const result = await db.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    })
    emitSessionLogout(userId)
    recordAudit({
      actorId: userId,
      action: auditAction,
      resourceId: userId,
      meta,
    })
    return result.count
  }

  async function issueSession(
    user: UserWithDoctor,
    meta: SessionMeta,
  ): Promise<{ accessToken: string; refreshToken: string; user: StaffUserDto }> {
    const refreshToken = generateOpaqueRefreshToken()
    const expiresAt = new Date(Date.now() + STAFF_SESSION_TTL_MS)

    await db.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256Hex(refreshToken),
        familyId: randomUUID(),
        userAgent: meta.userAgent ?? null,
        ip: meta.ip ?? null,
        expiresAt,
      },
    })

    const accessToken = signStaffAccessToken({
      userId: user.id,
      clinicId: user.clinicId,
      role: user.role,
    })

    return {
      accessToken,
      refreshToken,
      user: toStaffUserDto(user),
    }
  }

  async function recordFailedAttempt(
    user: Pick<UserWithDoctor, 'id' | 'clinicId' | 'role' | 'failedAttempts' | 'lockedUntil'>,
    now: Date,
    meta: SessionMeta,
    lockAction: string,
    onLock?: () => Promise<void>,
  ): Promise<never> {
    const baseAttempts = user.lockedUntil && user.lockedUntil <= now ? 0 : user.failedAttempts
    const nextAttempts = baseAttempts + 1

    if (nextAttempts >= MAX_FAILED_ATTEMPTS) {
      const lockedUntil = new Date(now.getTime() + LOCKOUT_DURATION_MS)
      await db.user.update({
        where: { id: user.id },
        data: { failedAttempts: 0, lockedUntil },
      })
      if (onLock) {
        await onLock()
      }
      recordAudit({
        clinicId: user.clinicId,
        actorId: user.id,
        actorRole: user.role,
        action: lockAction,
        resourceId: user.id,
        meta,
      })
      throw AppError.tooManyRequests(
        'Too many failed login attempts. Account locked for 15 minutes.',
        'TOO_MANY_ATTEMPTS',
      )
    }

    await db.user.update({
      where: { id: user.id },
      data: { failedAttempts: nextAttempts, lockedUntil: null },
    })
    throw AppError.unauthorized('Invalid credentials', 'INVALID_CREDENTIALS')
  }

  async function login(
    input: LoginInput,
    meta: SessionMeta = {},
  ): Promise<{ body: LoginResponseDto; refreshToken?: string }> {
    const normalizedEmail = input.email.trim().toLowerCase()
    const now = new Date()

    const user = await db.user.findUnique({
      where: { email: normalizedEmail },
      include: { doctor: { select: { id: true } } },
    })

    if (!user || !user.passwordHash) {
      throw AppError.unauthorized('Invalid credentials', 'INVALID_CREDENTIALS')
    }

    if (user.lockedUntil && user.lockedUntil > now) {
      throw AppError.tooManyRequests(
        'Too many failed login attempts. Please try again later.',
        'TOO_MANY_ATTEMPTS',
      )
    }

    const passwordMatches = await argon2
      .verify(user.passwordHash, input.password)
      .catch(() => false)
    if (!passwordMatches) {
      return recordFailedAttempt(user, now, meta, 'auth.login_locked')
    }

    if (user.failedAttempts > 0 || user.lockedUntil !== null) {
      await db.user.update({
        where: { id: user.id },
        data: { failedAttempts: 0, lockedUntil: null },
      })
    }

    if (user.status === 'deactivated') {
      throw AppError.forbidden('Account deactivated', 'FORBIDDEN')
    }
    if (user.status === 'invited') {
      throw AppError.forbidden('Account invitation pending', 'FORBIDDEN')
    }

    if (requiresTwoFactor(user.role, user.twoFactorEnabled)) {
      const isSetupNeeded = !user.twoFactorEnabled || !user.totpSecretEnc
      const challenge = await db.authChallenge.create({
        data: {
          userId: user.id,
          kind: isSetupNeeded ? 'setup_2fa' : 'login_2fa',
          expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
        },
      })

      return {
        body: isSetupNeeded
          ? { twoFactorSetupRequired: true, challengeId: challenge.id }
          : { twoFactorRequired: true, challengeId: challenge.id },
      }
    }

    const session = await issueSession(user, meta)
    recordAudit({
      clinicId: user.clinicId,
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.login_success',
      resourceId: user.id,
      meta,
    })

    return {
      body: { accessToken: session.accessToken, user: session.user },
      refreshToken: session.refreshToken,
    }
  }

  async function startTwoFactorSetup(input: TwoFactorChallengeInput): Promise<{
    otpauthUri: string
    secret: string
  }> {
    const now = new Date()
    const challenge = await db.authChallenge.findUnique({
      where: { id: input.challengeId },
      include: { user: true },
    })

    if (
      !challenge ||
      challenge.usedAt !== null ||
      challenge.expiresAt <= now ||
      challenge.kind !== 'setup_2fa'
    ) {
      throw AppError.unauthorized('Challenge expired', 'OTP_EXPIRED')
    }

    if (challenge.user.status !== 'active') {
      throw AppError.forbidden('Account deactivated', 'FORBIDDEN')
    }

    if (challenge.user.lockedUntil && challenge.user.lockedUntil > now) {
      throw AppError.tooManyRequests(
        'Too many failed attempts. Please try again later.',
        'TOO_MANY_ATTEMPTS',
      )
    }

    // Reuse an existing secret for this challenge so double calls (e.g. React StrictMode) stay consistent.
    let secret = challenge.secretEnc
    if (!secret) {
      const generated = generateTotpSecret()
      const updated = await db.authChallenge.updateMany({
        where: { id: challenge.id, usedAt: null, secretEnc: null },
        data: { secretEnc: generated },
      })
      if (updated.count === 1) {
        secret = generated
      } else {
        const reloaded = await db.authChallenge.findUnique({
          where: { id: challenge.id },
        })
        if (!reloaded || reloaded.usedAt !== null || reloaded.expiresAt <= now) {
          throw AppError.unauthorized('Challenge expired', 'OTP_EXPIRED')
        }
        secret = reloaded.secretEnc ?? generated
      }
    }

    return {
      otpauthUri: buildOtpAuthUri(challenge.user.email, secret),
      secret,
    }
  }

  async function verifyTwoFactorSetup(
    input: TwoFactorVerifyInput,
    meta: SessionMeta = {},
  ): Promise<{
    body: { accessToken: string; user: StaffUserDto; backupCodes: string[] }
    refreshToken: string
  }> {
    const now = new Date()
    const challenge = await db.authChallenge.findUnique({
      where: { id: input.challengeId },
      include: {
        user: {
          include: { doctor: { select: { id: true } } },
        },
      },
    })

    if (
      !challenge ||
      challenge.usedAt !== null ||
      challenge.expiresAt <= now ||
      challenge.kind !== 'setup_2fa'
    ) {
      throw AppError.unauthorized('Challenge expired', 'OTP_EXPIRED')
    }

    if (challenge.user.status !== 'active') {
      throw AppError.forbidden('Account deactivated', 'FORBIDDEN')
    }

    if (challenge.user.lockedUntil && challenge.user.lockedUntil > now) {
      throw AppError.tooManyRequests(
        'Too many failed attempts. Please try again later.',
        'TOO_MANY_ATTEMPTS',
      )
    }

    if (!challenge.secretEnc || !verifyTotpCode(challenge.secretEnc, input.code, now.getTime())) {
      await recordFailedAttempt(
        challenge.user,
        now,
        meta,
        'auth.2fa_setup_locked',
        async () => {
          await db.authChallenge.updateMany({
            where: { id: challenge.id, usedAt: null },
            data: { usedAt: now },
          })
        },
      ).catch((err: unknown) => {
        if (err instanceof AppError && err.code === 'TOO_MANY_ATTEMPTS') {
          throw err
        }
        throw AppError.badRequest('Invalid code', undefined, 'INVALID_OTP')
      })
    }

    const backupCodes = generateBackupCodes(BACKUP_CODE_COUNT)
    const hashedCodes = await Promise.all(backupCodes.map((code) => argon2.hash(code)))

    const updatedUser = await db.$transaction(async (tx) => {
      const consumed = await tx.authChallenge.updateMany({
        where: { id: challenge.id, usedAt: null },
        data: { usedAt: now },
      })
      if (consumed.count === 0) {
        throw AppError.unauthorized('Challenge expired', 'OTP_EXPIRED')
      }

      await tx.backupCode.deleteMany({ where: { userId: challenge.userId } })
      await tx.backupCode.createMany({
        data: hashedCodes.map((codeHash) => ({
          userId: challenge.userId,
          codeHash,
        })),
      })

      return tx.user.update({
        where: { id: challenge.userId },
        data: {
          twoFactorEnabled: true,
          totpSecretEnc: challenge.secretEnc,
          failedAttempts: 0,
          lockedUntil: null,
        },
        include: { doctor: { select: { id: true } } },
      })
    })

    const session = await issueSession(updatedUser, meta)
    recordAudit({
      clinicId: updatedUser.clinicId,
      actorId: updatedUser.id,
      actorRole: updatedUser.role,
      action: 'auth.2fa_setup_completed',
      resourceId: updatedUser.id,
      meta,
    })

    return {
      body: {
        accessToken: session.accessToken,
        user: session.user,
        backupCodes,
      },
      refreshToken: session.refreshToken,
    }
  }

  async function verifyTwoFactor(
    input: TwoFactorVerifyInput,
    meta: SessionMeta = {},
  ): Promise<{
    body: { accessToken: string; user: StaffUserDto }
    refreshToken: string
  }> {
    const now = new Date()
    const challenge = await db.authChallenge.findUnique({
      where: { id: input.challengeId },
      include: {
        user: {
          include: { doctor: { select: { id: true } } },
        },
      },
    })

    if (
      !challenge ||
      challenge.usedAt !== null ||
      challenge.expiresAt <= now ||
      challenge.kind !== 'login_2fa'
    ) {
      throw AppError.unauthorized('Challenge expired', 'OTP_EXPIRED')
    }

    const { user } = challenge
    if (user.status !== 'active') {
      throw AppError.forbidden('Account deactivated', 'FORBIDDEN')
    }
    if (user.lockedUntil && user.lockedUntil > now) {
      throw AppError.tooManyRequests(
        'Too many failed attempts. Please try again later.',
        'TOO_MANY_ATTEMPTS',
      )
    }
    if (!user.twoFactorEnabled || !user.totpSecretEnc) {
      throw AppError.unauthorized('Challenge expired', 'OTP_EXPIRED')
    }

    const totpValid = verifyTotpCode(user.totpSecretEnc, input.code, now.getTime())
    let matchedBackupId: string | null = null

    if (!totpValid) {
      const normalized = normalizeBackupCode(input.code)
      if (normalized.length > 0) {
        const unusedCodes = await db.backupCode.findMany({
          where: { userId: user.id, usedAt: null },
        })
        for (const candidate of unusedCodes) {
          const ok = await argon2.verify(candidate.codeHash, normalized).catch(() => false)
          if (ok) {
            matchedBackupId = candidate.id
            break
          }
        }
      }

      if (!matchedBackupId) {
        await recordFailedAttempt(user, now, meta, 'auth.2fa_locked', async () => {
          await db.authChallenge.updateMany({
            where: { id: challenge.id, usedAt: null },
            data: { usedAt: now },
          })
        }).catch((err: unknown) => {
          if (err instanceof AppError && err.code === 'TOO_MANY_ATTEMPTS') {
            throw err
          }
          throw AppError.badRequest('Invalid code', undefined, 'INVALID_OTP')
        })
      }
    }

    await db.$transaction(async (tx) => {
      const consumed = await tx.authChallenge.updateMany({
        where: { id: challenge.id, usedAt: null },
        data: { usedAt: now },
      })
      if (consumed.count === 0) {
        throw AppError.unauthorized('Challenge expired', 'OTP_EXPIRED')
      }

      if (matchedBackupId) {
        const burned = await tx.backupCode.updateMany({
          where: { id: matchedBackupId, usedAt: null },
          data: { usedAt: now },
        })
        if (burned.count === 0) {
          throw AppError.badRequest('Invalid code', undefined, 'INVALID_OTP')
        }
      }
    })

    if (user.failedAttempts > 0 || user.lockedUntil !== null) {
      await db.user.update({
        where: { id: user.id },
        data: { failedAttempts: 0, lockedUntil: null },
      })
    }

    const session = await issueSession(user, meta)
    recordAudit({
      clinicId: user.clinicId,
      actorId: user.id,
      actorRole: user.role,
      action: matchedBackupId ? 'auth.2fa_backup_code_used' : 'auth.2fa_verified',
      resourceId: user.id,
      meta,
    })

    return {
      body: {
        accessToken: session.accessToken,
        user: session.user,
      },
      refreshToken: session.refreshToken,
    }
  }

  async function refreshSession(
    rawRefreshToken: string | undefined,
    meta: SessionMeta = {},
  ): Promise<{
    body: { accessToken: string; user: StaffUserDto }
    refreshToken: string
  }> {
    if (!rawRefreshToken) {
      throw AppError.unauthorized('No session', 'UNAUTHENTICATED')
    }

    const now = new Date()
    const tokenHash = sha256Hex(rawRefreshToken)
    const existing = await db.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: { doctor: { select: { id: true } } },
        },
      },
    })

    if (!existing) {
      throw AppError.unauthorized('No session', 'UNAUTHENTICATED')
    }

    // Reuse detection: any replay of a rotated/revoked refresh token ends all sessions for that user.
    if (existing.revokedAt !== null) {
      await db.refreshToken.updateMany({
        where: { userId: existing.userId, revokedAt: null },
        data: { revokedAt: now },
      })
      emitSessionLogout(existing.userId)
      logger.warn(
        { userId: existing.userId, familyId: existing.familyId },
        'Refresh token reuse detected; revoked all active sessions',
      )
      recordAudit({
        clinicId: existing.user.clinicId,
        actorId: existing.userId,
        actorRole: existing.user.role,
        action: 'auth.refresh_reuse_detected',
        resourceId: existing.familyId,
        meta,
      })
      throw AppError.unauthorized('Session revoked due to token reuse', 'UNAUTHENTICATED')
    }

    if (existing.expiresAt <= now || existing.user.status !== 'active') {
      if (existing.user.status !== 'active') {
        await db.refreshToken.updateMany({
          where: { userId: existing.userId, revokedAt: null },
          data: { revokedAt: now },
        })
        emitSessionLogout(existing.userId)
      } else {
        await db.refreshToken.updateMany({
          where: { id: existing.id, revokedAt: null },
          data: { revokedAt: now },
        })
      }
      throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
    }

    const newRefreshToken = generateOpaqueRefreshToken()
    await db.$transaction(async (tx) => {
      const revoked = await tx.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: { revokedAt: now, lastUsedAt: now },
      })
      if (revoked.count === 0) {
        await tx.refreshToken.updateMany({
          where: { userId: existing.userId, revokedAt: null },
          data: { revokedAt: now },
        })
        throw AppError.unauthorized('Session revoked due to token reuse', 'UNAUTHENTICATED')
      }

      await tx.refreshToken.create({
        data: {
          userId: existing.userId,
          tokenHash: sha256Hex(newRefreshToken),
          familyId: existing.familyId,
          userAgent: meta.userAgent ?? existing.userAgent,
          ip: meta.ip ?? existing.ip,
          expiresAt: existing.expiresAt,
        },
      })
    })

    const accessToken = signStaffAccessToken({
      userId: existing.user.id,
      clinicId: existing.user.clinicId,
      role: existing.user.role,
    })

    return {
      body: {
        accessToken,
        user: toStaffUserDto(existing.user),
      },
      refreshToken: newRefreshToken,
    }
  }

  async function logout(
    rawRefreshToken: string | undefined,
    fallbackUserId?: string,
    meta: SessionMeta = {},
  ): Promise<void> {
    let userId = fallbackUserId

    if (rawRefreshToken) {
      const tokenHash = sha256Hex(rawRefreshToken)
      const existing = await db.refreshToken.findUnique({
        where: { tokenHash },
      })
      if (existing) {
        userId = existing.userId
        await db.refreshToken.updateMany({
          where: { tokenHash, revokedAt: null },
          data: { revokedAt: new Date() },
        })
      }
    }

    if (userId) {
      emitSessionLogout(userId)
      recordAudit({
        actorId: userId,
        action: 'auth.logout',
        resourceId: userId,
        meta,
      })
    }
  }

  async function unlock(
    userId: string,
    input: UnlockInput,
    meta: SessionMeta = {},
  ): Promise<void> {
    const now = new Date()
    const user = await db.user.findUnique({
      where: { id: userId },
      include: { doctor: { select: { id: true } } },
    })

    if (!user || user.status !== 'active' || !user.passwordHash) {
      throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
    }

    if (user.lockedUntil && user.lockedUntil > now) {
      throw AppError.tooManyRequests(
        'Too many failed login attempts. Please try again later.',
        'TOO_MANY_ATTEMPTS',
      )
    }

    const passwordMatches = await argon2
      .verify(user.passwordHash, input.password)
      .catch(() => false)

    if (!passwordMatches) {
      return recordFailedAttempt(user, now, meta, 'auth.unlock_locked', async () => {
        await db.refreshToken.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: now },
        })
        emitSessionLogout(user.id)
      })
    }

    if (user.failedAttempts > 0 || user.lockedUntil !== null) {
      await db.user.update({
        where: { id: user.id },
        data: { failedAttempts: 0, lockedUntil: null },
      })
    }
  }

  async function listSessions(
    userId: string,
    currentRawRefreshToken?: string,
  ): Promise<StaffSessionDto[]> {
    const now = new Date()
    const currentHash = currentRawRefreshToken ? sha256Hex(currentRawRefreshToken) : null
    const sessions = await db.refreshToken.findMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { lastUsedAt: 'desc' },
    })

    return sessions.map((s) => ({
      id: s.id,
      userAgent: s.userAgent,
      ip: s.ip,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      expiresAt: s.expiresAt,
      current: currentHash !== null && s.tokenHash === currentHash,
    }))
  }

  async function revokeSession(
    userId: string,
    sessionId: string,
    currentRawRefreshToken?: string,
    meta: SessionMeta = {},
  ): Promise<{ isCurrent: boolean }> {
    const now = new Date()
    const existing = await db.refreshToken.findFirst({
      where: { id: sessionId, userId, revokedAt: null },
    })

    if (!existing) {
      throw AppError.notFound('Session not found', 'NOT_FOUND')
    }

    await db.refreshToken.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: now },
    })

    const currentHash = currentRawRefreshToken ? sha256Hex(currentRawRefreshToken) : null
    const isCurrent = currentHash !== null && existing.tokenHash === currentHash

    recordAudit({
      actorId: userId,
      action: 'auth.session_revoked',
      resourceId: sessionId,
      meta,
    })

    return { isCurrent }
  }

  async function forgotPassword(
    input: ForgotPasswordInput,
    meta: SessionMeta = {},
  ): Promise<void> {
    const normalizedEmail = input.email.trim().toLowerCase()
    const now = new Date()

    const user = await db.user.findUnique({
      where: { email: normalizedEmail },
    })

    // Never reveal whether the email exists or its status.
    if (!user || user.status !== 'active') {
      return
    }

    const rawToken = randomBytes(32).toString('base64url')
    const resetTokenHash = sha256Hex(rawToken)
    const resetExpiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS)

    await db.user.update({
      where: { id: user.id },
      data: { resetTokenHash, resetExpiresAt },
    })

    const resetUrl = buildResetUrl(rawToken)
    await sendResetEmail({
      user: {
        id: user.id,
        clinicId: user.clinicId,
        name: user.name,
        email: user.email,
      },
      resetUrl,
      expiresInMinutes: Math.round(PASSWORD_RESET_TTL_MS / 60_000),
    }).catch((err: unknown) => {
      logger.error({ err, userId: user.id }, 'Failed to enqueue password reset email')
    })

    recordAudit({
      clinicId: user.clinicId,
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.password_reset_requested',
      resourceId: user.id,
      meta,
    })
  }

  async function resetPassword(
    input: ResetPasswordInput,
    meta: SessionMeta = {},
  ): Promise<void> {
    const now = new Date()
    const tokenHash = sha256Hex(input.token)

    const user = await db.user.findUnique({
      where: { resetTokenHash: tokenHash },
    })

    if (
      !user ||
      !user.resetExpiresAt ||
      user.resetExpiresAt <= now ||
      user.status === 'deactivated'
    ) {
      throw AppError.badRequest('Reset link expired', undefined, 'OTP_EXPIRED')
    }

    const passwordHash = await argon2.hash(input.password)

    await db.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: {
          id: user.id,
          resetTokenHash: tokenHash,
          resetExpiresAt: { gt: now },
        },
        data: {
          passwordHash,
          resetTokenHash: null,
          resetExpiresAt: null,
          failedAttempts: 0,
          lockedUntil: null,
        },
      })

      if (updated.count === 0) {
        throw AppError.badRequest('Reset link expired', undefined, 'OTP_EXPIRED')
      }

      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      })
    })

    emitSessionLogout(user.id)
    recordAudit({
      clinicId: user.clinicId,
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.password_reset',
      resourceId: user.id,
      meta,
    })
  }

  async function signup(
    input: SignupInput,
    meta: SessionMeta = {},
  ): Promise<{ twoFactorSetupRequired: true; challengeId: string }> {
    const normalizedEmail = input.email.trim().toLowerCase()
    const existing = await db.user.findUnique({ where: { email: normalizedEmail } })
    if (existing) {
      throw AppError.conflict('Email already registered', 'VALIDATION')
    }

    const baseSlug = slugifyClinicName(input.clinicName)
    let slug = baseSlug
    const slugTaken = await db.clinic.findUnique({ where: { slug } })
    if (slugTaken) {
      slug = `${baseSlug}-${randomBytes(2).toString('hex')}`
    }

    const passwordHash = await argon2.hash(input.password)
    const now = new Date()
    const trialEndsAt = new Date(now.getTime() + 14 * 86_400_000)

    const { clinic, user, challenge } = await db.$transaction(async (tx) => {
      const createdClinic = await tx.clinic.create({
        data: {
          slug,
          name: input.clinicName,
          phone: input.phone ?? '',
          email: normalizedEmail,
          address: '',
          city: input.city ?? '',
          onboardingStep: 0,
          onboardingDone: false,
          plan: 'trial',
          subscriptionStatus: 'trialing',
          trialEndsAt,
          doctorLimit: 2,
          reminder24h: true,
          reminder1h: true,
          followUpReminder: true,
          cancellationWindowHours: 4,
          refundPercentInsideWindow: 50,
          refundPercentOutsideWindow: 100,
          flagAiDictation: false,
          flagTvMode: true,
        },
      })

      const createdUser = await tx.user.create({
        data: {
          clinicId: createdClinic.id,
          name: input.name,
          email: normalizedEmail,
          passwordHash,
          role: 'admin',
          twoFactorEnabled: false,
          status: 'active',
        },
      })

      const createdChallenge = await tx.authChallenge.create({
        data: {
          userId: createdUser.id,
          kind: 'setup_2fa',
          expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
        },
      })

      return { clinic: createdClinic, user: createdUser, challenge: createdChallenge }
    })

    recordAudit({
      clinicId: clinic.id,
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.signup',
      resourceId: clinic.id,
      meta,
    })

    return { twoFactorSetupRequired: true, challengeId: challenge.id }
  }

  async function getInvite(token: string): Promise<{
    name: string
    email: string
    role: Role
    clinicName: string
  }> {
    const now = new Date()
    const user = await db.user.findUnique({
      where: { inviteToken: token },
      include: { clinic: { select: { name: true } } },
    })

    if (
      !user ||
      user.status !== 'invited' ||
      (user.inviteExpiresAt && user.inviteExpiresAt <= now)
    ) {
      throw AppError.notFound('Invite not found or already used', 'NOT_FOUND')
    }

    return {
      name: user.name,
      email: user.email,
      role: user.role,
      clinicName: user.clinic?.name ?? 'MediSync Clinic',
    }
  }

  async function acceptInvite(
    token: string,
    input: AcceptInviteInput,
    meta: SessionMeta = {},
  ): Promise<{ body: LoginResponseDto; refreshToken?: string }> {
    const now = new Date()
    const user = await db.user.findUnique({
      where: { inviteToken: token },
      include: { doctor: { select: { id: true } } },
    })

    if (
      !user ||
      user.status !== 'invited' ||
      (user.inviteExpiresAt && user.inviteExpiresAt <= now)
    ) {
      throw AppError.notFound('Invite not found or already used', 'NOT_FOUND')
    }

    const passwordHash = await argon2.hash(input.password)

    const activated = await db.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: {
          id: user.id,
          inviteToken: token,
          status: 'invited',
          OR: [{ inviteExpiresAt: null }, { inviteExpiresAt: { gt: now } }],
        },
        data: {
          passwordHash,
          status: 'active',
          inviteToken: null,
          inviteExpiresAt: null,
          failedAttempts: 0,
          lockedUntil: null,
        },
      })

      if (updated.count === 0) {
        throw AppError.notFound('Invite not found or already used', 'NOT_FOUND')
      }

      return tx.user.findUnique({
        where: { id: user.id },
        include: { doctor: { select: { id: true } } },
      })
    })

    if (!activated) {
      throw AppError.notFound('Invite not found or already used', 'NOT_FOUND')
    }

    if (requiresTwoFactor(activated.role, activated.twoFactorEnabled)) {
      const challenge = await db.authChallenge.create({
        data: {
          userId: activated.id,
          kind: 'setup_2fa',
          expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
        },
      })

      return {
        body: { twoFactorSetupRequired: true, challengeId: challenge.id },
      }
    }

    const session = await issueSession(activated, meta)
    recordAudit({
      clinicId: activated.clinicId,
      actorId: activated.id,
      actorRole: activated.role,
      action: 'auth.invite_accepted',
      resourceId: activated.id,
      meta,
    })

    return {
      body: { accessToken: session.accessToken, user: session.user },
      refreshToken: session.refreshToken,
    }
  }

  async function getMe(userId: string): Promise<StaffUserDto> {
    const user = await db.user.findUnique({
      where: { id: userId },
      include: { doctor: { select: { id: true } } },
    })
    if (!user || user.status !== 'active') {
      throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
    }
    return toStaffUserDto(user)
  }

  return {
    login,
    startTwoFactorSetup,
    verifyTwoFactorSetup,
    verifyTwoFactor,
    refreshSession,
    logout,
    unlock,
    listSessions,
    revokeSession,
    revokeAllSessions,
    forgotPassword,
    resetPassword,
    signup,
    getInvite,
    acceptInvite,
    getMe,
  }
}

export const authService = createAuthService()
