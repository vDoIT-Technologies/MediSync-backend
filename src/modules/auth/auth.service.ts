import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { PrismaClient, Role, UserStatus } from '@prisma/client'
import argon2 from 'argon2'
import { prisma as defaultPrisma } from '../../config/db.js'
import { env } from '../../config/env.js'
import { logger } from '../../config/logger.js'
import { enqueueAudit } from '../../queues/index.js'
import { AppError } from '../../utils/error.js'
import type { LoginInput, TwoFactorChallengeInput, TwoFactorVerifyInput } from './auth.schemas.js'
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
const MAX_FAILED_ATTEMPTS = 5
const LOCKOUT_DURATION_MS = 15 * 60_000
const BACKUP_CODE_COUNT = 10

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
  return {
    id: user.id,
    clinicId: user.clinicId,
    name: user.name,
    email: user.email,
    role: user.role,
    doctorId: user.doctor?.id ?? null,
    twoFactorEnabled: user.twoFactorEnabled,
    status: user.status,
    permissions: getPermissionsForRole(user.role),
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

export function createAuthService(db: PrismaClient = defaultPrisma as unknown as PrismaClient) {
  async function issueSession(
    user: UserWithDoctor,
    meta: SessionMeta,
  ): Promise<{ accessToken: string; refreshToken: string; user: StaffUserDto }> {
    const refreshToken = generateOpaqueRefreshToken()
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_HOURS * 3600_000)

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
      const baseAttempts = user.lockedUntil && user.lockedUntil <= now ? 0 : user.failedAttempts
      const nextAttempts = baseAttempts + 1

      if (nextAttempts >= MAX_FAILED_ATTEMPTS) {
        const lockedUntil = new Date(now.getTime() + LOCKOUT_DURATION_MS)
        await db.user.update({
          where: { id: user.id },
          data: { failedAttempts: 0, lockedUntil },
        })
        recordAudit({
          clinicId: user.clinicId,
          actorId: user.id,
          actorRole: user.role,
          action: 'auth.login_locked',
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

    const secret = generateTotpSecret()
    await db.authChallenge.update({
      where: { id: challenge.id },
      data: { secretEnc: secret },
    })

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

    if (!challenge.secretEnc || !verifyTotpCode(challenge.secretEnc, input.code, now.getTime())) {
      throw AppError.badRequest('Invalid code', undefined, 'INVALID_OTP')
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
        throw AppError.badRequest('Invalid code', undefined, 'INVALID_OTP')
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
      await db.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: { revokedAt: now },
      })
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

  async function logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken) return
    await db.refreshToken.updateMany({
      where: { tokenHash: sha256Hex(rawRefreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    })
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
    getMe,
  }
}

export const authService = createAuthService()
