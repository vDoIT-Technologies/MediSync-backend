import { randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '../../config/db.js'
import { env } from '../../config/env.js'
import { logger } from '../../config/logger.js'
import { enqueueNotification } from '../../queues/index.js'
import { AppError } from '../../utils/error.js'
import { assertTenantRecord, clinicScope } from '../../utils/tenancy.js'
import {
  DOCTOR_COLORS,
  buildDefaultWeek,
  toDoctorDto,
  type CreateDoctorInput,
  type DoctorDto,
  type UpdateDoctorInput,
} from './doctors.schemas.js'

export const INVITE_TTL_MS = 48 * 3600_000

export function buildInviteUrl(token: string): string {
  const baseUrl = env.APP_URL.replace(/\/+$/, '')
  return `${baseUrl}/auth/invite/${encodeURIComponent(token)}`
}

export async function defaultSendInviteEmail(params: {
  clinicId: string
  clinicName: string
  email: string
  role: string
  inviteUrl: string
  recipientId: string
  db: PrismaClient
}): Promise<void> {
  const text = `${params.clinicName} invited you to MediSync as ${params.role}. Accept: ${params.inviteUrl}`

  await params.db.notification
    .create({
      data: {
        clinicId: params.clinicId,
        channel: 'email',
        recipient: params.email,
        template: 'staff_invite',
        text,
        status: 'sent',
        sentAt: new Date(),
      },
    })
    .catch((err: unknown) => {
      logger.warn({ err, clinicId: params.clinicId }, 'Failed to persist invite notification row')
    })

  await enqueueNotification({
    clinicId: params.clinicId,
    template: 'staff_invite',
    channels: ['email'],
    recipientType: 'staff',
    recipientId: params.recipientId,
    vars: {
      email: params.email,
      role: params.role,
      clinicName: params.clinicName,
      inviteUrl: params.inviteUrl,
      expiresInHours: 48,
    },
  }).catch((err: unknown) => {
    logger.warn({ err, clinicId: params.clinicId }, 'Failed to enqueue invite email job')
  })
}

export interface DoctorsServiceDeps {
  sendInviteEmail?: (params: {
    clinicId: string
    clinicName: string
    email: string
    role: string
    inviteUrl: string
    recipientId: string
  }) => Promise<void>
}

export function createDoctorsService(
  db: PrismaClient = defaultPrisma as unknown as PrismaClient,
  deps: DoctorsServiceDeps = {},
) {
  const sendInviteEmail =
    deps.sendInviteEmail ?? ((params) => defaultSendInviteEmail({ ...params, db }))

  async function listDoctors(clinicId: string): Promise<DoctorDto[]> {
    const rows = await db.doctor.findMany({
      where: clinicScope(clinicId),
      orderBy: { createdAt: 'asc' },
    })
    return rows.map(toDoctorDto)
  }

  async function createDoctor(
    clinicId: string,
    actorUserId: string,
    input: CreateDoctorInput,
  ): Promise<DoctorDto> {
    const clinic = await db.clinic.findUnique({ where: { id: clinicId } })
    if (!clinic) {
      throw AppError.notFound('Clinic not found', 'NOT_FOUND')
    }

    const activeCount = await db.doctor.count({
      where: clinicScope(clinicId, { active: true }),
    })
    if (activeCount >= clinic.doctorLimit) {
      throw AppError.planLimit('Doctor limit reached', 'PLAN_LIMIT')
    }

    const normalizedEmail = !input.isMe && input.email ? input.email.trim().toLowerCase() : null
    if (normalizedEmail) {
      const emailTaken = await db.user.findUnique({ where: { email: normalizedEmail } })
      if (emailTaken) {
        throw AppError.conflict('Email already registered', 'VALIDATION')
      }
    }

    if (input.isMe) {
      const alreadyLinked = await db.doctor.findUnique({ where: { userId: actorUserId } })
      if (alreadyLinked) {
        throw AppError.conflict('Your account is already linked to a doctor profile', 'VALIDATION')
      }
    }

    const color =
      input.color ?? input.colour ?? DOCTOR_COLORS[activeCount % DOCTOR_COLORS.length]!
    const slotMinutes = input.slotMinutes ?? 15
    const inviteToken = normalizedEmail ? randomBytes(24).toString('base64url') : null
    const inviteExpiresAt = inviteToken ? new Date(Date.now() + INVITE_TTL_MS) : null

    const { doctor, invitedUser } = await db.$transaction(async (tx) => {
      let linkedUserId: string | null = input.isMe ? actorUserId : null
      let createdUser: { id: string; email: string } | null = null

      if (normalizedEmail && inviteToken && inviteExpiresAt) {
        const u = await tx.user.create({
          data: {
            clinicId,
            name: input.name,
            email: normalizedEmail,
            role: 'doctor',
            twoFactorEnabled: false,
            status: 'invited',
            inviteToken,
            inviteExpiresAt,
          },
        })
        linkedUserId = u.id
        createdUser = { id: u.id, email: u.email }
      }

      const createdDoctor = await tx.doctor.create({
        data: {
          clinicId,
          userId: linkedUserId,
          name: input.name,
          specialty: input.specialty ?? '',
          qualification: input.qualification ?? '',
          registrationNo: input.registrationNo ?? '',
          feeClinic: input.feeClinic ?? 50000,
          feeVideo: input.feeVideo ?? 40000,
          slotMinutes,
          bio: input.bio ?? null,
          signatureFileId: input.signatureFileId ?? null,
          active: true,
          color,
        },
      })

      const defaultBlocks = buildDefaultWeek(slotMinutes).map((b) => ({
        ...b,
        doctorId: createdDoctor.id,
      }))
      await tx.scheduleBlock.createMany({ data: defaultBlocks })

      return { doctor: createdDoctor, invitedUser: createdUser }
    })

    if (invitedUser && inviteToken) {
      await sendInviteEmail({
        clinicId,
        clinicName: clinic.name,
        email: invitedUser.email,
        role: 'doctor',
        inviteUrl: buildInviteUrl(inviteToken),
        recipientId: invitedUser.id,
      })
    }

    return toDoctorDto(doctor)
  }

  async function updateDoctor(
    clinicId: string,
    doctorId: string,
    input: UpdateDoctorInput,
  ): Promise<DoctorDto> {
    const found = await db.doctor.findUnique({ where: { id: doctorId } })
    const existing = assertTenantRecord(found, clinicId, 'Doctor not found')

    if (input.active === true && !existing.active) {
      const clinic = await db.clinic.findUnique({ where: { id: clinicId } })
      const activeCount = await db.doctor.count({
        where: clinicScope(clinicId, { active: true }),
      })
      if (clinic && activeCount >= clinic.doctorLimit) {
        throw AppError.planLimit('Doctor limit reached', 'PLAN_LIMIT')
      }
    }

    const nextColor = input.color ?? input.colour
    const updated = await db.doctor.update({
      where: { id: doctorId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.specialty !== undefined ? { specialty: input.specialty } : {}),
        ...(input.qualification !== undefined ? { qualification: input.qualification } : {}),
        ...(input.registrationNo !== undefined ? { registrationNo: input.registrationNo } : {}),
        ...(input.feeClinic !== undefined ? { feeClinic: input.feeClinic } : {}),
        ...(input.feeVideo !== undefined ? { feeVideo: input.feeVideo } : {}),
        ...(input.slotMinutes !== undefined ? { slotMinutes: input.slotMinutes } : {}),
        ...(input.bio !== undefined ? { bio: input.bio } : {}),
        ...(input.signatureFileId !== undefined ? { signatureFileId: input.signatureFileId } : {}),
        ...(nextColor !== undefined ? { color: nextColor } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
      },
    })

    return toDoctorDto(updated)
  }

  return {
    listDoctors,
    createDoctor,
    updateDoctor,
  }
}

export const doctorsService = createDoctorsService()
