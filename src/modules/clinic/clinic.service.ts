import type { PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '../../config/db.js'
import { AppError } from '../../utils/error.js'
import { toClinicDto, type ClinicDto, type UpdateClinicInput } from './clinic.schemas.js'

export function createClinicService(db: PrismaClient = defaultPrisma as unknown as PrismaClient) {
  async function getClinic(clinicId: string): Promise<ClinicDto> {
    const clinic = await db.clinic.findUnique({ where: { id: clinicId } })
    if (!clinic) {
      throw AppError.notFound('Clinic not found', 'NOT_FOUND')
    }
    return toClinicDto(clinic)
  }

  async function updateClinic(clinicId: string, input: UpdateClinicInput): Promise<ClinicDto> {
    const existing = await db.clinic.findUnique({ where: { id: clinicId } })
    if (!existing) {
      throw AppError.notFound('Clinic not found', 'NOT_FOUND')
    }

    const updated = await db.clinic.update({
      where: { id: clinicId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.city !== undefined ? { city: input.city } : {}),
        ...(input.about !== undefined ? { about: input.about } : {}),
        ...(input.logoFileId !== undefined ? { logoFileId: input.logoFileId } : {}),
        ...(input.letterheadNote !== undefined ? { letterheadNote: input.letterheadNote } : {}),
        ...(input.onboardingStep !== undefined ? { onboardingStep: input.onboardingStep } : {}),
        ...(input.onboardingDone !== undefined ? { onboardingDone: input.onboardingDone } : {}),
        ...(input.settings?.reminder24h !== undefined
          ? { reminder24h: input.settings.reminder24h }
          : {}),
        ...(input.settings?.reminder1h !== undefined
          ? { reminder1h: input.settings.reminder1h }
          : {}),
        ...(input.settings?.followUpReminder !== undefined
          ? { followUpReminder: input.settings.followUpReminder }
          : {}),
        ...(input.settings?.cancellationWindowHours !== undefined
          ? { cancellationWindowHours: input.settings.cancellationWindowHours }
          : {}),
        ...(input.settings?.refundPercentInsideWindow !== undefined
          ? { refundPercentInsideWindow: input.settings.refundPercentInsideWindow }
          : {}),
        ...(input.settings?.refundPercentOutsideWindow !== undefined
          ? { refundPercentOutsideWindow: input.settings.refundPercentOutsideWindow }
          : {}),
        ...(input.settings?.flags?.aiDictation !== undefined
          ? { flagAiDictation: input.settings.flags.aiDictation }
          : {}),
        ...(input.settings?.flags?.tvMode !== undefined
          ? { flagTvMode: input.settings.flags.tvMode }
          : {}),
      },
    })

    return toClinicDto(updated)
  }

  return {
    getClinic,
    updateClinic,
  }
}

export const clinicService = createClinicService()
