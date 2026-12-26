import type { PrismaClient } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { patientOtpSchema } from '../patientAuth.schemas.js'
import {
  createMemoryPatientStore,
  createPatientAuthService,
} from '../patientAuth.service.js'

function createFakePatientPrisma() {
  const clinics = [
    { id: 'cln_sunrise', slug: 'sunrise', name: 'Sunrise Family Clinic', onboardingDone: true },
    { id: 'cln_pending', slug: 'pending', name: 'Pending Clinic', onboardingDone: false },
  ]
  const patients = [
    {
      id: 'pat_meera',
      clinicId: 'cln_sunrise',
      name: 'Meera Iyer',
      phone: '+919800000001',
      dob: '1988-04-12',
      ageYears: 38,
      gender: 'female',
      bloodGroup: 'B+',
      email: 'meera@example.com',
      abhaId: null,
      lastVisitAt: null,
      createdAt: new Date('2026-01-01'),
    },
    {
      id: 'pat_aarav',
      clinicId: 'cln_sunrise',
      name: 'Aarav Iyer',
      phone: '+919800000001',
      dob: '2017-09-03',
      ageYears: 9,
      gender: 'male',
      bloodGroup: 'B+',
      email: null,
      abhaId: null,
      lastVisitAt: null,
      createdAt: new Date('2026-01-02'),
    },
  ]

  const db = {
    clinic: {
      findUnique: async ({ where }: { where: { slug: string } }) =>
        clinics.find((c) => c.slug === where.slug) ?? null,
    },
    patient: {
      findMany: async ({ where }: { where: { clinicId: string; phone: string } }) =>
        patients.filter((p) => p.clinicId === where.clinicId && p.phone === where.phone),
    },
    notification: {
      create: async () => ({}),
    },
  }

  return { db: db as unknown as PrismaClient }
}

describe('PatientAuthService (BE-010)', () => {
  it('validates Indian E.164 phone format', () => {
    expect(patientOtpSchema.safeParse({ phone: '+919800000001', clinicSlug: 'sunrise' }).success).toBe(true)
    expect(patientOtpSchema.safeParse({ phone: '+915800000001', clinicSlug: 'sunrise' }).success).toBe(false)
    expect(patientOtpSchema.safeParse({ phone: '9800000001', clinicSlug: 'sunrise' }).success).toBe(false)
  })

  it('sends OTP (max 3/10min, new replaces old), verifies family session, rotates refresh, and revokes on reuse', async () => {
    const { db } = createFakePatientPrisma()
    const store = createMemoryPatientStore()
    const sent: Array<{ code: string; fallbackEmail: string | null }> = []
    const codes = ['111111', '222222', '333333', '444444']
    let idx = 0

    const auth = createPatientAuthService(db, {
      store,
      generateOtp: () => codes[idx++]!,
      emitSessionLogout: () => undefined,
      sendOtpNotification: async ({ code, fallbackEmail }) => {
        sent.push({ code, fallbackEmail })
      },
    })

    await auth.sendOtp({ phone: '+919800000001', clinicSlug: 'sunrise' })
    await auth.sendOtp({ phone: '+919800000001', clinicSlug: 'sunrise' })
    await auth.sendOtp({ phone: '+919800000001', clinicSlug: 'sunrise' })

    expect(sent).toHaveLength(3)
    expect(sent[0]?.fallbackEmail).toBe('meera@example.com')

    // 4th send within 10 min is rate-limited
    await expect(
      auth.sendOtp({ phone: '+919800000001', clinicSlug: 'sunrise' }),
    ).rejects.toMatchObject({ statusCode: 429, code: 'TOO_MANY_ATTEMPTS' })

    // Old code 111111 was replaced by 333333
    await expect(
      auth.verifyOtp({ phone: '+919800000001', clinicSlug: 'sunrise', code: '111111' }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_OTP' })

    // Latest code succeeds and returns all family patients + activePatientId
    const verified = await auth.verifyOtp({
      phone: '+919800000001',
      clinicSlug: 'sunrise',
      code: '333333',
    })
    expect(verified.body.phone).toBe('+919800000001')
    expect(verified.body.clinicId).toBe('cln_sunrise')
    expect(verified.body.patients).toHaveLength(2)
    expect(verified.body.activePatientId).toBe('pat_meera')

    // Single-use OTP cannot be reused
    await expect(
      auth.verifyOtp({ phone: '+919800000001', clinicSlug: 'sunrise', code: '333333' }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'OTP_EXPIRED' })

    // Refresh rotates token; reusing old token revokes entire family
    const rotated = await auth.refreshSession(verified.refreshToken)
    expect(rotated.refreshToken).not.toBe(verified.refreshToken)
    expect(rotated.body.patients).toHaveLength(2)

    await expect(auth.refreshSession(verified.refreshToken)).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
    })
    await expect(auth.refreshSession(rotated.refreshToken)).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
    })
  })

  it('locks OTP after 5 wrong attempts with TOO_MANY_ATTEMPTS', async () => {
    const { db } = createFakePatientPrisma()
    const store = createMemoryPatientStore()
    const auth = createPatientAuthService(db, {
      store,
      generateOtp: () => '654321',
      emitSessionLogout: () => undefined,
      sendOtpNotification: async () => undefined,
    })

    await auth.sendOtp({ phone: '+919800000001', clinicSlug: 'sunrise' })

    for (let i = 0; i < 4; i++) {
      await expect(
        auth.verifyOtp({ phone: '+919800000001', clinicSlug: 'sunrise', code: '000000' }),
      ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_OTP' })
    }

    await expect(
      auth.verifyOtp({ phone: '+919800000001', clinicSlug: 'sunrise', code: '000000' }),
    ).rejects.toMatchObject({ statusCode: 429, code: 'TOO_MANY_ATTEMPTS' })

    // OTP was invalidated
    await expect(
      auth.verifyOtp({ phone: '+919800000001', clinicSlug: 'sunrise', code: '654321' }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'OTP_EXPIRED' })
  })
})
