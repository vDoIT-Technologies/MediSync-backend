import type { Clinic, PrismaClient } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { slugifyClinicName, updateClinicSchema } from '../clinic.schemas.js'
import { createClinicService } from '../clinic.service.js'

function createFakeClinicPrisma() {
  const clinics: Clinic[] = [
    {
      id: 'cln_1',
      slug: 'sunrise',
      name: 'Sunrise Clinic',
      phone: '+918040000000',
      email: 'hello@sunrise.example',
      address: 'MG Road',
      city: 'Bengaluru',
      about: null,
      gstNumber: null,
      timezone: 'Asia/Kolkata',
      logoFileId: null,
      letterheadNote: null,
      onboardingStep: 0,
      onboardingDone: false,
      plan: 'trial',
      subscriptionStatus: 'trialing',
      trialEndsAt: new Date('2027-01-09T00:00:00.000Z'),
      renewsAt: null,
      doctorLimit: 2,
      reminder24h: true,
      reminder1h: true,
      followUpReminder: true,
      cancellationWindowHours: 4,
      refundPercentInsideWindow: 50,
      refundPercentOutsideWindow: 100,
      flagAiDictation: false,
      flagTvMode: true,
      bookingWindowDays: 30,
      createdAt: new Date('2026-12-26T00:00:00.000Z'),
      updatedAt: new Date('2026-12-26T00:00:00.000Z'),
    },
  ]

  const db = {
    clinic: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        clinics.find((c) => c.id === where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<Clinic> }) => {
        const c = clinics.find((x) => x.id === where.id)!
        Object.assign(c, data)
        return { ...c }
      },
    },
  }

  return { db: db as unknown as PrismaClient, clinics }
}

describe('ClinicService (BE-011)', () => {
  it('slugifies clinic names cleanly', () => {
    expect(slugifyClinicName('Sunrise Family Clinic!')).toBe('sunrise-family-clinic')
    expect(slugifyClinicName('---')).toBe('clinic')
  })

  it('updates onboarding progress and nested settings while ignoring id, slug, and plan', async () => {
    const { db, clinics } = createFakeClinicPrisma()
    const service = createClinicService(db)

    // Schema strips non-editable fields
    const parsed = updateClinicSchema.parse({
      id: 'hacked',
      slug: 'hacked-slug',
      plan: { plan: 'multi', doctorLimit: 999 },
      onboardingStep: 6,
      onboardingDone: true,
      letterheadNote: 'Care first',
      settings: {
        cancellationWindowHours: 6,
        refundPercentInsideWindow: 40,
        flags: { aiDictation: true },
      },
    })

    const updated = await service.updateClinic('cln_1', parsed)
    expect(updated.id).toBe('cln_1')
    expect(updated.slug).toBe('sunrise')
    expect(updated.plan.plan).toBe('trial')
    expect(updated.plan.doctorLimit).toBe(2)
    expect(updated.onboardingStep).toBe(6)
    expect(updated.onboardingDone).toBe(true)
    expect(updated.letterheadNote).toBe('Care first')
    expect(updated.settings.cancellationWindowHours).toBe(6)
    expect(updated.settings.refundPercentInsideWindow).toBe(40)
    expect(updated.settings.flags.aiDictation).toBe(true)
    expect(updated.settings.flags.tvMode).toBe(true)
    expect(clinics[0]?.slug).toBe('sunrise')
  })
})
