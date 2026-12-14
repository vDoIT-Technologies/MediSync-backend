import type { PrismaClient, Role, UserStatus } from '@prisma/client'
import argon2 from 'argon2'
import { beforeEach, describe, expect, it } from 'vitest'
import { AppError } from '../../../utils/error.js'
import { createAuthService } from '../auth.service.js'
import { generateTotpCode } from '../totp.js'

interface MemUser {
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

interface MemChallenge {
  id: string
  userId: string
  kind: string
  secretEnc: string | null
  expiresAt: Date
  usedAt: Date | null
}

interface MemBackupCode {
  id: string
  userId: string
  codeHash: string
  usedAt: Date | null
}

interface MemRefreshToken {
  id: string
  userId: string
  tokenHash: string
  familyId: string
  userAgent: string | null
  ip: string | null
  expiresAt: Date
  lastUsedAt: Date
  revokedAt: Date | null
}

function createFakePrisma(initialUsers: MemUser[]) {
  const users = initialUsers.map((u) => ({ ...u }))
  const challenges: MemChallenge[] = []
  const backupCodes: MemBackupCode[] = []
  const refreshTokens: MemRefreshToken[] = []
  let seq = 0

  const models = {
    user: {
      findUnique: async ({ where }: { where: { id?: string; email?: string } }) => {
        const user = users.find((u) =>
          where.id !== undefined ? u.id === where.id : u.email === where.email,
        )
        return user ? { ...user } : null
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MemUser> }) => {
        const user = users.find((u) => u.id === where.id)!
        Object.assign(user, data)
        return { ...user }
      },
    },
    authChallenge: {
      create: async ({
        data,
      }: {
        data: { userId: string; kind: string; expiresAt: Date; secretEnc?: string | null }
      }) => {
        const row: MemChallenge = {
          id: `chl_${++seq}`,
          userId: data.userId,
          kind: data.kind,
          secretEnc: data.secretEnc ?? null,
          expiresAt: data.expiresAt,
          usedAt: null,
        }
        challenges.push(row)
        return { ...row }
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = challenges.find((c) => c.id === where.id)
        if (!row) return null
        const user = users.find((u) => u.id === row.userId)!
        return { ...row, user: { ...user } }
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MemChallenge> }) => {
        const row = challenges.find((c) => c.id === where.id)!
        Object.assign(row, data)
        return { ...row }
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; usedAt: null }
        data: Partial<MemChallenge>
      }) => {
        let count = 0
        for (const row of challenges) {
          if (row.id === where.id && row.usedAt === where.usedAt) {
            Object.assign(row, data)
            count++
          }
        }
        return { count }
      },
    },
    backupCode: {
      findMany: async ({ where }: { where: { userId: string; usedAt: null } }) =>
        backupCodes.filter((b) => b.userId === where.userId && b.usedAt === where.usedAt),
      deleteMany: async ({ where }: { where: { userId: string } }) => {
        for (let i = backupCodes.length - 1; i >= 0; i--) {
          if (backupCodes[i]?.userId === where.userId) {
            backupCodes.splice(i, 1)
          }
        }
        return { count: 0 }
      },
      createMany: async ({ data }: { data: Array<{ userId: string; codeHash: string }> }) => {
        for (const item of data) {
          backupCodes.push({
            id: `bc_${++seq}`,
            userId: item.userId,
            codeHash: item.codeHash,
            usedAt: null,
          })
        }
        return { count: data.length }
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; usedAt: null }
        data: Partial<MemBackupCode>
      }) => {
        let count = 0
        for (const row of backupCodes) {
          if (row.id === where.id && row.usedAt === where.usedAt) {
            Object.assign(row, data)
            count++
          }
        }
        return { count }
      },
    },
    refreshToken: {
      create: async ({
        data,
      }: {
        data: {
          userId: string
          tokenHash: string
          familyId: string
          userAgent: string | null
          ip: string | null
          expiresAt: Date
        }
      }) => {
        const row: MemRefreshToken = {
          id: `rt_${++seq}`,
          ...data,
          lastUsedAt: new Date(),
          revokedAt: null,
        }
        refreshTokens.push(row)
        return { ...row }
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => {
        const row = refreshTokens.find((t) => t.tokenHash === where.tokenHash)
        if (!row) return null
        const user = users.find((u) => u.id === row.userId)!
        return { ...row, user: { ...user } }
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id?: string; userId?: string; tokenHash?: string; revokedAt: null }
        data: Partial<MemRefreshToken>
      }) => {
        let count = 0
        for (const row of refreshTokens) {
          if (
            (where.id === undefined || row.id === where.id) &&
            (where.userId === undefined || row.userId === where.userId) &&
            (where.tokenHash === undefined || row.tokenHash === where.tokenHash) &&
            row.revokedAt === where.revokedAt
          ) {
            Object.assign(row, data)
            count++
          }
        }
        return { count }
      },
    },
  }

  const db = {
    ...models,
    $transaction: async <T>(fn: (tx: typeof models) => Promise<T>) => fn(models),
  }

  return { db: db as unknown as PrismaClient, challenges, backupCodes, refreshTokens, users }
}

describe('AuthService (BE-006)', () => {
  let passwordHash: string

  beforeEach(async () => {
    passwordHash = await argon2.hash('Demo@1234')
  })

  it('logs in receptionist directly with accessToken, permissions[], and refreshToken', async () => {
    const { db } = createFakePrisma([
      {
        id: 'usr_rec',
        clinicId: 'cln_1',
        name: 'Rahul Verma',
        email: 'reception@sunrise.example',
        passwordHash,
        role: 'receptionist',
        twoFactorEnabled: false,
        totpSecretEnc: null,
        status: 'active',
        failedAttempts: 0,
        lockedUntil: null,
        doctor: null,
      },
    ])

    const auth = createAuthService(db)
    const result = await auth.login({
      email: 'Reception@Sunrise.Example',
      password: 'Demo@1234',
    })

    expect('accessToken' in result.body).toBe(true)
    if ('accessToken' in result.body) {
      expect(result.body.user.role).toBe('receptionist')
      expect(result.body.user.permissions).toContain('queue.manage')
      expect(result.body.user.permissions).not.toContain('visit.write')
    }
    expect(result.refreshToken).toMatch(/^rt_/)
  })

  it('locks account for 15 minutes after 5 wrong passwords with TOO_MANY_ATTEMPTS', async () => {
    const { db } = createFakePrisma([
      {
        id: 'usr_admin',
        clinicId: 'cln_1',
        name: 'Priya Sharma',
        email: 'admin@sunrise.example',
        passwordHash,
        role: 'admin',
        twoFactorEnabled: true,
        totpSecretEnc: 'JBSWY3DPEHPK3PXP',
        status: 'active',
        failedAttempts: 0,
        lockedUntil: null,
        doctor: null,
      },
    ])

    const auth = createAuthService(db)

    for (let i = 0; i < 4; i++) {
      await expect(
        auth.login({ email: 'admin@sunrise.example', password: 'wrong' }),
      ).rejects.toMatchObject({
        statusCode: 401,
        code: 'INVALID_CREDENTIALS',
      })
    }

    await expect(
      auth.login({ email: 'admin@sunrise.example', password: 'wrong' }),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'TOO_MANY_ATTEMPTS',
    })

    await expect(
      auth.login({ email: 'admin@sunrise.example', password: 'Demo@1234' }),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'TOO_MANY_ATTEMPTS',
    })
  })

  it('returns FORBIDDEN for deactivated staff', async () => {
    const { db } = createFakePrisma([
      {
        id: 'usr_dead',
        clinicId: 'cln_1',
        name: 'Mohan Das',
        email: 'mohan@sunrise.example',
        passwordHash,
        role: 'receptionist',
        twoFactorEnabled: false,
        totpSecretEnc: null,
        status: 'deactivated',
        failedAttempts: 0,
        lockedUntil: null,
        doctor: null,
      },
    ])

    const auth = createAuthService(db)
    await expect(
      auth.login({ email: 'mohan@sunrise.example', password: 'Demo@1234' }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    })
  })

  it('completes mandatory 2FA setup, generates 10 hashed backup codes, and burns backup code on verify', async () => {
    const { db, backupCodes } = createFakePrisma([
      {
        id: 'usr_doc',
        clinicId: 'cln_1',
        name: 'Dr. Ananya Rao',
        email: 'doctor@sunrise.example',
        passwordHash,
        role: 'doctor',
        twoFactorEnabled: false,
        totpSecretEnc: null,
        status: 'active',
        failedAttempts: 0,
        lockedUntil: null,
        doctor: { id: 'doc_rao' },
      },
    ])

    const auth = createAuthService(db)

    const step1 = await auth.login({
      email: 'doctor@sunrise.example',
      password: 'Demo@1234',
    })
    expect(step1.body).toMatchObject({ twoFactorSetupRequired: true })
    const setupChallengeId = (step1.body as { challengeId: string }).challengeId

    const { otpauthUri, secret } = await auth.startTwoFactorSetup({ challengeId: setupChallengeId })
    expect(otpauthUri).toContain('otpauth://totp/MediSync:doctor%40sunrise.example')

    const validTotp = generateTotpCode(secret)
    const setupDone = await auth.verifyTwoFactorSetup({
      challengeId: setupChallengeId,
      code: validTotp,
    })

    expect(setupDone.body.backupCodes).toHaveLength(10)
    expect(backupCodes).toHaveLength(10)
    expect(backupCodes[0]?.codeHash).not.toBe(setupDone.body.backupCodes[0])
    expect(setupDone.body.user.doctorId).toBe('doc_rao')
    expect(setupDone.body.user.twoFactorEnabled).toBe(true)

    // Challenge is single-use
    await expect(
      auth.verifyTwoFactorSetup({ challengeId: setupChallengeId, code: validTotp }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'OTP_EXPIRED' })

    // Next login requires 2FA challenge and accepts a backup code once
    const step2 = await auth.login({
      email: 'doctor@sunrise.example',
      password: 'Demo@1234',
    })
    expect(step2.body).toMatchObject({ twoFactorRequired: true })
    const loginChallengeId = (step2.body as { challengeId: string }).challengeId

    const backupCode = setupDone.body.backupCodes[0]!
    const verified = await auth.verifyTwoFactor({
      challengeId: loginChallengeId,
      code: backupCode,
    })
    expect(verified.body.accessToken).toBeTruthy()

    // Reusing the burned backup code fails
    const step3 = await auth.login({
      email: 'doctor@sunrise.example',
      password: 'Demo@1234',
    })
    const thirdChallengeId = (step3.body as { challengeId: string }).challengeId
    await expect(
      auth.verifyTwoFactor({ challengeId: thirdChallengeId, code: backupCode }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_OTP' })
  })

  it('rotates refresh tokens and revokes all user sessions on refresh token reuse', async () => {
    const { db, refreshTokens } = createFakePrisma([
      {
        id: 'usr_rec',
        clinicId: 'cln_1',
        name: 'Rahul Verma',
        email: 'reception@sunrise.example',
        passwordHash,
        role: 'receptionist',
        twoFactorEnabled: false,
        totpSecretEnc: null,
        status: 'active',
        failedAttempts: 0,
        lockedUntil: null,
        doctor: null,
      },
    ])

    const auth = createAuthService(db)
    const loginRes = await auth.login({
      email: 'reception@sunrise.example',
      password: 'Demo@1234',
    })
    const rt1 = loginRes.refreshToken!

    const rotated = await auth.refreshSession(rt1)
    const rt2 = rotated.refreshToken
    expect(rt2).not.toBe(rt1)
    expect(refreshTokens.filter((t) => t.revokedAt === null)).toHaveLength(1)

    // Replaying rt1 revokes rt2 (and all sessions)
    await expect(auth.refreshSession(rt1)).rejects.toBeInstanceOf(AppError)
    expect(refreshTokens.filter((t) => t.revokedAt === null)).toHaveLength(0)

    // rt2 is now also rejected
    await expect(auth.refreshSession(rt2)).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
    })
  })

  it('returns user with permissions[] from getMe', async () => {
    const { db } = createFakePrisma([
      {
        id: 'usr_admin',
        clinicId: 'cln_1',
        name: 'Priya Sharma',
        email: 'admin@sunrise.example',
        passwordHash,
        role: 'admin',
        twoFactorEnabled: true,
        totpSecretEnc: 'JBSWY3DPEHPK3PXP',
        status: 'active',
        failedAttempts: 0,
        lockedUntil: null,
        doctor: null,
      },
    ])

    const auth = createAuthService(db)
    const me = await auth.getMe('usr_admin')
    expect(me.email).toBe('admin@sunrise.example')
    expect(me.permissions).toContain('clinic.manage')
    expect(me.permissions).toContain('staff.manage')
  })
})
