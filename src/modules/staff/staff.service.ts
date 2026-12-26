import { randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '../../config/db.js'
import { AppError } from '../../utils/error.js'
import { assertTenantRecord, clinicScope } from '../../utils/tenancy.js'
import { authService, toStaffUserDto, type StaffUserDto } from '../auth/auth.service.js'
import {
  INVITE_TTL_MS,
  buildInviteUrl,
  defaultSendInviteEmail,
} from '../doctors/doctors.service.js'
import type { InviteStaffInput, UpdateStaffStatusInput } from './staff.schemas.js'

export interface StaffServiceDeps {
  revokeAllSessions?: (userId: string) => Promise<number>
  sendInviteEmail?: (params: {
    clinicId: string
    clinicName: string
    email: string
    role: string
    inviteUrl: string
    recipientId: string
  }) => Promise<void>
}

export function createStaffService(
  db: PrismaClient = defaultPrisma as unknown as PrismaClient,
  deps: StaffServiceDeps = {},
) {
  const revokeAllSessions =
    deps.revokeAllSessions ??
    ((userId: string) => authService.revokeAllSessions(userId, {}, 'staff.deactivated'))
  const sendInviteEmail =
    deps.sendInviteEmail ?? ((params) => defaultSendInviteEmail({ ...params, db }))

  async function listStaff(clinicId: string): Promise<StaffUserDto[]> {
    const users = await db.user.findMany({
      where: clinicScope(clinicId),
      include: { doctor: { select: { id: true } } },
      orderBy: { createdAt: 'asc' },
    })
    return users.map(toStaffUserDto)
  }

  async function inviteStaff(clinicId: string, input: InviteStaffInput): Promise<StaffUserDto> {
    const normalizedEmail = input.email.trim().toLowerCase()
    const clinic = await db.clinic.findUnique({ where: { id: clinicId } })
    if (!clinic) {
      throw AppError.notFound('Clinic not found', 'NOT_FOUND')
    }

    const existing = await db.user.findUnique({ where: { email: normalizedEmail } })
    if (existing) {
      throw AppError.conflict('Email already used', 'VALIDATION')
    }

    const inviteToken = randomBytes(24).toString('base64url')
    const inviteExpiresAt = new Date(Date.now() + INVITE_TTL_MS)

    const user = await db.user.create({
      data: {
        clinicId,
        name: input.name,
        email: normalizedEmail,
        role: input.role,
        twoFactorEnabled: false,
        status: 'invited',
        inviteToken,
        inviteExpiresAt,
      },
      include: { doctor: { select: { id: true } } },
    })

    await sendInviteEmail({
      clinicId,
      clinicName: clinic.name,
      email: user.email,
      role: user.role,
      inviteUrl: buildInviteUrl(inviteToken),
      recipientId: user.id,
    })

    return toStaffUserDto(user)
  }

  async function updateStaffStatus(
    clinicId: string,
    actorUserId: string,
    targetUserId: string,
    input: UpdateStaffStatusInput,
  ): Promise<StaffUserDto> {
    const found = await db.user.findUnique({
      where: { id: targetUserId },
      include: { doctor: { select: { id: true, active: true } } },
    })
    const target = assertTenantRecord(found, clinicId, 'User not found')

    if (target.id === actorUserId && input.status === 'deactivated') {
      throw AppError.badRequest('You cannot deactivate yourself', undefined, 'VALIDATION')
    }

    if (input.status === 'active' && target.doctor && !target.doctor.active) {
      const clinic = await db.clinic.findUnique({ where: { id: clinicId } })
      const activeCount = await db.doctor.count({
        where: clinicScope(clinicId, { active: true }),
      })
      if (clinic && activeCount >= clinic.doctorLimit) {
        throw AppError.planLimit('Doctor limit reached', 'PLAN_LIMIT')
      }
    }

    const updated = await db.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id: target.id },
        data: { status: input.status },
        include: { doctor: { select: { id: true } } },
      })

      if (target.doctor) {
        await tx.doctor.update({
          where: { id: target.doctor.id },
          data: { active: input.status === 'active' },
        })
      }

      return u
    })

    if (input.status === 'deactivated') {
      await revokeAllSessions(target.id)
    }

    return toStaffUserDto(updated)
  }

  return {
    listStaff,
    inviteStaff,
    updateStaffStatus,
  }
}

export const staffService = createStaffService()
