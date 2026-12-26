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
  inviteToken?: string | null
  inviteExpiresAt?: Date | null
  resetTokenHash?: string | null
  resetExpiresAt?: Date | null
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
  createdAt: Date
  expiresAt: Date
  lastUsedAt: Date
  revokedAt: Date | null
}

function createFakePrisma(initialUsers: MemUser[]) {
  const clinics: Array<{ id: string; slug: string; name: string }> = []
  const users = initialUsers.map((u) => ({ ...u }))
  const challenges: MemChallenge[] = []
  const backupCodes: MemBackupCode[] = []
  const refreshTokens: MemRefreshToken[] = []
  let seq = 0

  const models = {
    clinic: {
      findUnique: async ({ where }: { where: { slug?: string; id?: string } }) =>
        clinics.find((c) => (where.slug ? c.slug === where.slug : c.id === where.id)) ?? null,
      create: async ({ data }: { data: { slug: string; name: string } }) => {
        const row = { id: `cln_${++seq}`, slug: data.slug, name: data.name }
        clinics.push(row)
        return row
      },
    },
    user: {
      findUnique: async ({
        where,
      }: {
        where: { id?: string; email?: string; resetTokenHash?: string; inviteToken?: string }
      }) => {
        const user = users.find((u) => {
          if (where.id !== undefined) return u.id === where.id
          if (where.email !== undefined) return u.email === where.email
          if (where.resetTokenHash !== undefined) return u.resetTokenHash === where.resetTokenHash
          if (where.inviteToken !== undefined) return u.inviteToken === where.inviteToken
          return false
        })
        if (!user) return null
        const clinic = clinics.find((c) => c.id === user.clinicId) ?? null
        return { ...user, clinic }
      },
      create: async ({
        data,
      }: {
        data: {
          clinicId: string | null
          name: string
          email: string
          passwordHash: string
          role: Role
          twoFactorEnabled: boolean
          status: UserStatus
        }
      }) => {
        const user: MemUser = {
          id: `usr_${++seq}`,
          ...data,
          totpSecretEnc: null,
          failedAttempts: 0,
          lockedUntil: null,
          doctor: null,
        }
        users.push(user)
        return { ...user }
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MemUser> }) => {
        const user = users.find((u) => u.id === where.id)!
        Object.assign(user, data)
        return { ...user }
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          id?: string
          resetTokenHash?: string
          resetExpiresAt?: { gt: Date }
          inviteToken?: string
          status?: UserStatus
        }
        data: Partial<MemUser>
      }) => {
        let count = 0
        for (const user of users) {
          if (
            (where.id === undefined || user.id === where.id) &&
            (where.resetTokenHash === undefined || user.resetTokenHash === where.resetTokenHash) &&
            (where.inviteToken === undefined || user.inviteToken === where.inviteToken) &&
            (where.status === undefined || user.status === where.status) &&
            (where.resetExpiresAt === undefined ||
              (user.resetExpiresAt != null && user.resetExpiresAt > where.resetExpiresAt.gt))
          ) {
            Object.assign(user, data)
            count++
          }
        }
        return { count }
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
        where: { id: string; usedAt: null; secretEnc?: null }
        data: Partial<MemChallenge>
      }) => {
        let count = 0
        for (const row of challenges) {
          if (
            row.id === where.id &&
            row.usedAt === where.usedAt &&
            (where.secretEnc === undefined || row.secretEnc === where.secretEnc)
          ) {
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
          createdAt: new Date(),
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
      findFirst: async ({
        where,
      }: {
        where: { id?: string; userId?: string; revokedAt?: null }
      }) => {
        const row = refreshTokens.find(
          (t) =>
            (where.id === undefined || t.id === where.id) &&
            (where.userId === undefined || t.userId === where.userId) &&
            (where.revokedAt === undefined || t.revokedAt === where.revokedAt),
        )
        return row ? { ...row } : null
      },
      findMany: async ({
        where,
      }: {
        where: { userId?: string; revokedAt?: null; expiresAt?: { gt: Date } }
      }) =>
        refreshTokens
          .filter(
            (t) =>
              (where.userId === undefined || t.userId === where.userId) &&
              (where.revokedAt === undefined || t.revokedAt === where.revokedAt) &&
              (where.expiresAt === undefined || t.expiresAt > where.expiresAt.gt),
          )
          .sort((a, b) => b.lastUsedAt.getTime() - a.lastUsedAt.getTime())
          .map((t) => ({ ...t })),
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

  it('reuses the same TOTP secret on repeated startTwoFactorSetup calls', async () => {
    const { db } = createFakePrisma([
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
    const step1 = await auth.login({ email: 'doctor@sunrise.example', password: 'Demo@1234' })
    const challengeId = (step1.body as { challengeId: string }).challengeId

    const [first, second] = await Promise.all([
      auth.startTwoFactorSetup({ challengeId }),
      auth.startTwoFactorSetup({ challengeId }),
    ])
    const third = await auth.startTwoFactorSetup({ challengeId })

    expect(second.secret).toBe(first.secret)
    expect(second.otpauthUri).toBe(first.otpauthUri)
    expect(third.secret).toBe(first.secret)
  })

  it('locks account and consumes challenge after 5 wrong 2FA verify attempts', async () => {
    const { db, challenges } = createFakePrisma([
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
    const step1 = await auth.login({ email: 'admin@sunrise.example', password: 'Demo@1234' })
    const challengeId = (step1.body as { challengeId: string }).challengeId

    for (let i = 0; i < 4; i++) {
      await expect(auth.verifyTwoFactor({ challengeId, code: '000000' })).rejects.toMatchObject({
        statusCode: 400,
        code: 'INVALID_OTP',
      })
    }

    await expect(auth.verifyTwoFactor({ challengeId, code: '000000' })).rejects.toMatchObject({
      statusCode: 429,
      code: 'TOO_MANY_ATTEMPTS',
    })
    expect(challenges.find((c) => c.id === challengeId)?.usedAt).not.toBeNull()

    await expect(
      auth.login({ email: 'admin@sunrise.example', password: 'Demo@1234' }),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'TOO_MANY_ATTEMPTS',
    })
  })

  it('locks account and consumes challenge after 5 wrong 2FA setup verify attempts', async () => {
    const { db, challenges } = createFakePrisma([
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
    const step1 = await auth.login({ email: 'doctor@sunrise.example', password: 'Demo@1234' })
    const challengeId = (step1.body as { challengeId: string }).challengeId
    await auth.startTwoFactorSetup({ challengeId })

    for (let i = 0; i < 4; i++) {
      await expect(
        auth.verifyTwoFactorSetup({ challengeId, code: '000000' }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INVALID_OTP',
      })
    }

    await expect(
      auth.verifyTwoFactorSetup({ challengeId, code: '000000' }),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'TOO_MANY_ATTEMPTS',
    })
    expect(challenges.find((c) => c.id === challengeId)?.usedAt).not.toBeNull()

    await expect(
      auth.login({ email: 'doctor@sunrise.example', password: 'Demo@1234' }),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'TOO_MANY_ATTEMPTS',
    })
  })

  it('unlocks with valid password, locks and revokes sessions after 5 wrong unlock attempts (BE-007)', async () => {
    const loggedOutUsers: string[] = []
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

    const auth = createAuthService(db, {
      emitSessionLogout: (userId) => loggedOutUsers.push(userId),
    })

    await auth.login({ email: 'reception@sunrise.example', password: 'Demo@1234' })
    await expect(auth.unlock('usr_rec', { password: 'Demo@1234' })).resolves.toBeUndefined()

    for (let i = 0; i < 4; i++) {
      await expect(auth.unlock('usr_rec', { password: 'wrong' })).rejects.toMatchObject({
        statusCode: 401,
        code: 'INVALID_CREDENTIALS',
      })
    }

    await expect(auth.unlock('usr_rec', { password: 'wrong' })).rejects.toMatchObject({
      statusCode: 429,
      code: 'TOO_MANY_ATTEMPTS',
    })
    expect(refreshTokens.filter((t) => t.revokedAt === null)).toHaveLength(0)
    expect(loggedOutUsers).toContain('usr_rec')
  })

  it('lists and revokes active sessions and emits session.logout on logout (BE-007)', async () => {
    const loggedOutUsers: string[] = []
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

    const auth = createAuthService(db, {
      emitSessionLogout: (userId) => loggedOutUsers.push(userId),
    })

    const s1 = await auth.login(
      { email: 'reception@sunrise.example', password: 'Demo@1234' },
      { ip: '10.0.0.1', userAgent: 'Chrome' },
    )
    const s2 = await auth.login(
      { email: 'reception@sunrise.example', password: 'Demo@1234' },
      { ip: '10.0.0.2', userAgent: 'Safari' },
    )

    const sessions = await auth.listSessions('usr_rec', s1.refreshToken)
    expect(sessions).toHaveLength(2)
    expect(sessions.find((s) => s.current)?.ip).toBe('10.0.0.1')

    const otherSession = sessions.find((s) => !s.current)!
    const revokeRes = await auth.revokeSession('usr_rec', otherSession.id, s1.refreshToken)
    expect(revokeRes.isCurrent).toBe(false)
    expect(refreshTokens.filter((t) => t.revokedAt === null)).toHaveLength(1)

    await auth.logout(s1.refreshToken)
    expect(refreshTokens.filter((t) => t.revokedAt === null)).toHaveLength(0)
    expect(loggedOutUsers).toEqual(['usr_rec'])

    // Deactivated user attempting refresh gets all sessions revoked & logout emitted
    expect(s2.refreshToken).toBeTruthy()
  })

  it('revokes all sessions and emits logout when deactivated user refreshes (BE-007)', async () => {
    const loggedOutUsers: string[] = []
    const { db, users, refreshTokens } = createFakePrisma([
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

    const auth = createAuthService(db, {
      emitSessionLogout: (userId) => loggedOutUsers.push(userId),
    })

    const s1 = await auth.login({ email: 'reception@sunrise.example', password: 'Demo@1234' })
    await auth.login({ email: 'reception@sunrise.example', password: 'Demo@1234' })

    users[0]!.status = 'deactivated'

    await expect(auth.refreshSession(s1.refreshToken)).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
    })
    expect(refreshTokens.filter((t) => t.revokedAt === null)).toHaveLength(0)
    expect(loggedOutUsers).toEqual(['usr_rec'])
  })

  it('handles forgot/reset password flow: hashed token, single-use, new password, revokes sessions (BE-058)', async () => {
    const loggedOutUsers: string[] = []
    const sentEmails: Array<{ resetUrl: string; email: string }> = []
    const { db, users, refreshTokens } = createFakePrisma([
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

    const auth = createAuthService(db, {
      emitSessionLogout: (userId) => loggedOutUsers.push(userId),
      sendResetEmail: async ({ user, resetUrl }) => {
        sentEmails.push({ email: user.email, resetUrl })
      },
    })

    await auth.login({ email: 'reception@sunrise.example', password: 'Demo@1234' })
    expect(refreshTokens.filter((t) => t.revokedAt === null)).toHaveLength(1)

    // Unknown email succeeds silently without sending an email
    await expect(auth.forgotPassword({ email: 'nobody@sunrise.example' })).resolves.toBeUndefined()
    expect(sentEmails).toHaveLength(0)

    // Known email stores only a hash and builds URL from configured APP_URL
    await auth.forgotPassword({ email: 'Reception@Sunrise.Example' })
    expect(sentEmails).toHaveLength(1)
    const rawToken = sentEmails[0]!.resetUrl.split('/auth/reset/')[1]!
    expect(rawToken).toBeTruthy()
    expect(sentEmails[0]!.resetUrl).toContain('/auth/reset/')
    expect(users[0]!.resetTokenHash).toBeTruthy()
    expect(users[0]!.resetTokenHash).not.toBe(rawToken)

    // Reset sets new password, clears token, revokes sessions, and emits session.logout
    await auth.resetPassword({ token: rawToken, password: 'NewPassword123' })
    expect(refreshTokens.filter((t) => t.revokedAt === null)).toHaveLength(0)
    expect(loggedOutUsers).toEqual(['usr_rec'])

    // Single-use token cannot be reused
    await expect(
      auth.resetPassword({ token: rawToken, password: 'AnotherPassword123' }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'OTP_EXPIRED',
    })

    // Old password fails, new password works
    await expect(
      auth.login({ email: 'reception@sunrise.example', password: 'Demo@1234' }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' })
    const relogin = await auth.login({
      email: 'reception@sunrise.example',
      password: 'NewPassword123',
    })
    expect('accessToken' in relogin.body).toBe(true)
  })

  it('signs up a clinic on a 14-day trial and returns a 2FA setup challenge (BE-011)', async () => {
    const { db, users } = createFakePrisma([])
    const auth = createAuthService(db)

    const result = await auth.signup({
      clinicName: 'Care Plus Clinic',
      name: 'Dr. Owner',
      email: 'Owner@CarePlus.Example',
      password: 'StrongPassword1',
      phone: '+919800001111',
      city: 'Pune',
    })

    expect(result.twoFactorSetupRequired).toBe(true)
    expect(result.challengeId).toBeTruthy()
    expect(users[0]?.role).toBe('admin')
    expect(users[0]?.email).toBe('owner@careplus.example')

    await expect(
      auth.signup({
        clinicName: 'Duplicate',
        name: 'Other',
        email: 'owner@careplus.example',
        password: 'StrongPassword1',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'VALIDATION' })
  })

  it('verifies and accepts single-use invite links (BE-012)', async () => {
    const { db } = createFakePrisma([
      {
        id: 'usr_inv_doc',
        clinicId: 'cln_1',
        name: 'Dr. Invited',
        email: 'invited-doc@sunrise.example',
        passwordHash: null,
        role: 'doctor',
        twoFactorEnabled: false,
        totpSecretEnc: null,
        status: 'invited',
        inviteToken: 'tok_doc_123',
        inviteExpiresAt: new Date(Date.now() + 3600_000),
        failedAttempts: 0,
        lockedUntil: null,
        doctor: { id: 'doc_1' },
      },
      {
        id: 'usr_inv_rec',
        clinicId: 'cln_1',
        name: 'Front Desk',
        email: 'front@sunrise.example',
        passwordHash: null,
        role: 'receptionist',
        twoFactorEnabled: false,
        totpSecretEnc: null,
        status: 'invited',
        inviteToken: 'tok_rec_123',
        inviteExpiresAt: new Date(Date.now() + 3600_000),
        failedAttempts: 0,
        lockedUntil: null,
        doctor: null,
      },
    ])

    const auth = createAuthService(db)

    const preview = await auth.getInvite('tok_doc_123')
    expect(preview.email).toBe('invited-doc@sunrise.example')
    expect(preview.role).toBe('doctor')

    // Doctor must set up 2FA after accepting invite
    const acceptedDoc = await auth.acceptInvite('tok_doc_123', { password: 'StrongPassword1' })
    expect(acceptedDoc.body).toMatchObject({ twoFactorSetupRequired: true })

    // Single-use invite fails second time
    await expect(auth.getInvite('tok_doc_123')).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    })

    // Receptionist gets session directly
    const acceptedRec = await auth.acceptInvite('tok_rec_123', { password: 'StrongPassword1' })
    expect('accessToken' in acceptedRec.body).toBe(true)
    expect(acceptedRec.refreshToken).toMatch(/^rt_/)
  })
})
