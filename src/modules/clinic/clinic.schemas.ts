import type { Clinic } from '@prisma/client'
import { z } from 'zod'

export interface ClinicDto {
  id: string
  slug: string
  name: string
  phone: string
  email: string
  address: string
  city: string
  about: string | null
  logoFileId: string | null
  letterheadNote: string | null
  onboardingStep: number
  onboardingDone: boolean
  plan: {
    plan: Clinic['plan']
    status: Clinic['subscriptionStatus']
    trialEndsAt: string | null
    renewsAt: string | null
    doctorLimit: number
  }
  settings: {
    reminder24h: boolean
    reminder1h: boolean
    followUpReminder: boolean
    cancellationWindowHours: number
    refundPercentInsideWindow: number
    refundPercentOutsideWindow: number
    flags: {
      aiDictation: boolean
      tvMode: boolean
    }
  }
  createdAt: string
}

export const updateClinicSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().email().optional(),
  address: z.string().trim().max(300).optional(),
  city: z.string().trim().max(100).optional(),
  about: z.string().trim().max(1000).nullable().optional(),
  logoFileId: z.string().trim().nullable().optional(),
  letterheadNote: z.string().trim().max(500).nullable().optional(),
  onboardingStep: z.number().int().min(0).max(6).optional(),
  onboardingDone: z.boolean().optional(),
  settings: z
    .object({
      reminder24h: z.boolean().optional(),
      reminder1h: z.boolean().optional(),
      followUpReminder: z.boolean().optional(),
      cancellationWindowHours: z.number().int().min(0).max(168).optional(),
      refundPercentInsideWindow: z.number().int().min(0).max(100).optional(),
      refundPercentOutsideWindow: z.number().int().min(0).max(100).optional(),
      flags: z
        .object({
          aiDictation: z.boolean().optional(),
          tvMode: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
})

export type UpdateClinicInput = z.infer<typeof updateClinicSchema>

export function toClinicDto(c: Clinic): ClinicDto {
  return {
    id: c.id,
    slug: c.slug,
    name: c.name,
    phone: c.phone,
    email: c.email,
    address: c.address,
    city: c.city,
    about: c.about,
    logoFileId: c.logoFileId,
    letterheadNote: c.letterheadNote,
    onboardingStep: c.onboardingStep,
    onboardingDone: c.onboardingDone,
    plan: {
      plan: c.plan,
      status: c.subscriptionStatus,
      trialEndsAt: c.trialEndsAt ? c.trialEndsAt.toISOString() : null,
      renewsAt: c.renewsAt ? c.renewsAt.toISOString() : null,
      doctorLimit: c.doctorLimit,
    },
    settings: {
      reminder24h: c.reminder24h,
      reminder1h: c.reminder1h,
      followUpReminder: c.followUpReminder,
      cancellationWindowHours: c.cancellationWindowHours,
      refundPercentInsideWindow: c.refundPercentInsideWindow,
      refundPercentOutsideWindow: c.refundPercentOutsideWindow,
      flags: {
        aiDictation: c.flagAiDictation,
        tvMode: c.flagTvMode,
      },
    },
    createdAt: c.createdAt.toISOString(),
  }
}

export function slugifyClinicName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30)
  return base || 'clinic'
}
