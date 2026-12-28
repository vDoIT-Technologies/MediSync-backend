import { Prisma } from '@prisma/client'
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'
import { prisma } from '../../config/db.js'
import { logger } from '../../config/logger.js'
import { redis } from '../../config/redis.js'
import {
  buildReminderJobId,
  enqueueNotification,
  getRemindersQueue,
  scheduleReminder,
} from '../../queues/index.js'
import { emitToClinic } from '../../services/realtime.service.js'
import { AppError } from '../../utils/error.js'
import { maskPhone } from '../../utils/tenancy.js'
import type { AuditContext } from '../files/files.service.js'
import type { Permission } from '../auth/permissions.js'
import { createPatient } from '../patients/patients.service.js'
import { getAvailableSlots, invalidateSlotCache } from '../slots/slots.service.js'
import type {
  CreateAppointmentInput,
  ListAppointmentsQuery,
  PatchAppointmentInput,
  WalkInInput,
} from './appointments.schemas.js'

const CLINIC_TZ = 'Asia/Kolkata'

const APPOINTMENT_INCLUDE = {
  patient: {
    select: {
      id: true,
      name: true,
      phone: true,
      gender: true,
      ageYears: true,
      dob: true,
      allergiesEnc: true,
    },
  },
  doctor: {
    select: {
      id: true,
      name: true,
      specialty: true,
      color: true,
    },
  },
  visit: {
    select: {
      id: true,
    },
  },
} as const

type AppointmentWithRelations = Prisma.AppointmentGetPayload<{
  include: typeof APPOINTMENT_INCLUDE
}>

function parseAllergies(raw: string | null | undefined, canReadClinical: boolean): string[] {
  if (!canReadClinical || !raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

export function formatAppointmentDto(
  appt: AppointmentWithRelations,
  permissions: readonly Permission[],
) {
  const canReadPhone = permissions.includes('patient.phone.full')
  const canReadClinical = permissions.includes('patient.read')

  return {
    id: appt.id,
    clinicId: appt.clinicId,
    doctorId: appt.doctorId,
    patientId: appt.patientId,
    start: appt.startAt.toISOString(),
    end: appt.endAt.toISOString(),
    type: appt.type,
    status: appt.status,
    source: appt.source,
    token: appt.token,
    checkedInAt: appt.checkedInAt?.toISOString() ?? null,
    paymentStatus: appt.paymentStatus,
    fee: appt.fee,
    consentAt: appt.consentAt?.toISOString() ?? null,
    visitId: appt.visit?.id ?? null,
    reason: appt.reason ?? undefined,
    createdAt: appt.createdAt.toISOString(),
    patient: {
      id: appt.patient.id,
      name: appt.patient.name,
      phone: canReadPhone ? appt.patient.phone : maskPhone(appt.patient.phone),
      gender: appt.patient.gender,
      ageYears: appt.patient.ageYears,
      dob: appt.patient.dob,
      allergies: parseAllergies(appt.patient.allergiesEnc, canReadClinical),
    },
    doctor: appt.doctor,
  }
}

/**
 * Generates a monotonically increasing daily token per doctor per clinic day using Redis INCR,
 * falling back to MAX(token)+1 in PostgreSQL if Redis is unavailable.
 */
export async function allocateDoctorToken(
  clinicId: string,
  doctorId: string,
  date: Date = new Date(),
  tz: string = CLINIC_TZ,
): Promise<number> {
  const dayStr = formatInTimeZone(date, tz, 'yyyy-MM-dd')
  const redisKey = `token:${clinicId}:${doctorId}:${dayStr}`

  if (redis.status === 'ready') {
    try {
      const token = await redis.incr(redisKey)
      if (token === 1) {
        await redis.expire(redisKey, 36 * 3600)
      }
      return token
    } catch {
      // Fallback to DB below
    }
  }

  const dayStart = fromZonedTime(`${dayStr}T00:00:00`, tz)
  const dayEnd = fromZonedTime(`${dayStr}T23:59:59.999`, tz)
  const agg = await prisma.appointment.aggregate({
    where: {
      clinicId,
      doctorId,
      createdAt: { gte: dayStart, lte: dayEnd },
      token: { not: null },
    },
    _max: { token: true },
  })
  return (agg._max.token ?? 0) + 1
}

export async function scheduleAppointmentReminders(params: {
  clinicId: string
  appointmentId: string
  patientId: string
  doctorId: string
  startAt: Date
  reminder24h: boolean
  reminder1h: boolean
}): Promise<void> {
  const nowMs = Date.now()
  try {
    if (params.reminder24h) {
      const delay24h = params.startAt.getTime() - 24 * 3600_000 - nowMs
      if (delay24h > 0) {
        await scheduleReminder(
          {
            clinicId: params.clinicId,
            appointmentId: params.appointmentId,
            patientId: params.patientId,
            doctorId: params.doctorId,
            reminderType: '24h',
            scheduledFor: params.startAt.toISOString(),
          },
          delay24h,
        )
      }
    }

    if (params.reminder1h) {
      const delay2h = params.startAt.getTime() - 3600_000 - nowMs
      if (delay2h > 0) {
        await scheduleReminder(
          {
            clinicId: params.clinicId,
            appointmentId: params.appointmentId,
            patientId: params.patientId,
            doctorId: params.doctorId,
            reminderType: '2h',
            scheduledFor: params.startAt.toISOString(),
          },
          delay2h,
        )
      }
    }
  } catch (err) {
    logger.warn({ err, appointmentId: params.appointmentId }, 'Failed to schedule reminders')
  }
}

export async function removeAppointmentReminders(appointmentId: string): Promise<void> {
  try {
    const queue = getRemindersQueue()
    for (const kind of ['24h', '2h', 'custom'] as const) {
      const job = await queue.getJob(buildReminderJobId(appointmentId, kind))
      if (job) await job.remove().catch(() => undefined)
    }
  } catch {
    // Non-fatal
  }
}

export async function listAppointments(
  clinicId: string,
  query: ListAppointmentsQuery,
  permissions: readonly Permission[],
) {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { timezone: true },
  })
  const tz = clinic?.timezone ?? CLINIC_TZ

  const where: Prisma.AppointmentWhereInput = {
    clinicId,
    // Unpaid online bookings never appear in clinic lists (BE-016)
    status: { notIn: ['held', 'pending_payment'] },
    ...(query.doctorId && query.doctorId !== 'all' ? { doctorId: query.doctorId } : {}),
  }

  if (query.from || query.to) {
    where.startAt = {
      ...(query.from ? { gte: fromZonedTime(`${query.from}T00:00:00`, tz) } : {}),
      ...(query.to ? { lte: fromZonedTime(`${query.to}T23:59:59.999`, tz) } : {}),
    }
  }

  const rows = await prisma.appointment.findMany({
    where,
    include: APPOINTMENT_INCLUDE,
    orderBy: { startAt: 'asc' },
  })

  return rows.map((r) => formatAppointmentDto(r, permissions))
}

export async function getAppointmentById(
  clinicId: string,
  id: string,
  permissions: readonly Permission[],
) {
  const appt = await prisma.appointment.findUnique({
    where: { id },
    include: APPOINTMENT_INCLUDE,
  })
  if (!appt || appt.clinicId !== clinicId) {
    throw AppError.notFound('Appointment not found')
  }
  return formatAppointmentDto(appt, permissions)
}

export async function createReceptionAppointment(
  clinicId: string,
  input: CreateAppointmentInput,
  permissions: readonly Permission[],
) {
  const [clinic, doctor, patient] = await Promise.all([
    prisma.clinic.findUnique({
      where: { id: clinicId },
      select: { timezone: true, reminder24h: true, reminder1h: true },
    }),
    prisma.doctor.findUnique({ where: { id: input.doctorId } }),
    prisma.patient.findUnique({ where: { id: input.patientId } }),
  ])

  if (!clinic || !doctor || doctor.clinicId !== clinicId || !doctor.active) {
    throw AppError.notFound('Doctor not found')
  }
  if (!patient || patient.clinicId !== clinicId) {
    throw AppError.notFound('Patient not found')
  }

  const startAt = new Date(input.start)
  const day = formatInTimeZone(startAt, clinic.timezone || CLINIC_TZ, 'yyyy-MM-dd')
  const slots = await getAvailableSlots({
    clinicId,
    doctorId: doctor.id,
    day,
    type: input.type,
  })

  const matchingSlot = slots.find(
    (s) => new Date(s.start).getTime() === startAt.getTime() && s.available,
  )
  if (!matchingSlot) {
    throw AppError.conflict('This slot is no longer available', 'SLOT_TAKEN')
  }

  const endAt = new Date(matchingSlot.end)
  const fee = input.type === 'video' ? doctor.feeVideo : doctor.feeClinic

  let created: AppointmentWithRelations
  try {
    created = await prisma.appointment.create({
      data: {
        clinicId,
        doctorId: doctor.id,
        patientId: patient.id,
        startAt,
        endAt,
        type: input.type,
        status: 'booked',
        source: 'reception',
        paymentStatus: 'unpaid',
        fee,
        reason: input.reason ?? null,
      },
      include: APPOINTMENT_INCLUDE,
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw AppError.conflict('This slot is already booked', 'SLOT_TAKEN')
    }
    throw err
  }

  await invalidateSlotCache(doctor.id, day)
  emitToClinic(clinicId, {
    type: 'appointments.changed',
    clinicId,
    appointmentId: created.id,
  })

  enqueueNotification({
    clinicId,
    template: 'appointment_confirmed',
    channels: ['whatsapp', 'email'],
    recipientType: 'patient',
    recipientId: patient.id,
    vars: {
      appointmentId: created.id,
      doctorName: doctor.name,
      start: created.startAt.toISOString(),
    },
  }).catch(() => undefined)

  await scheduleAppointmentReminders({
    clinicId,
    appointmentId: created.id,
    patientId: patient.id,
    doctorId: doctor.id,
    startAt,
    reminder24h: clinic.reminder24h,
    reminder1h: clinic.reminder1h,
  })

  return formatAppointmentDto(created, permissions)
}

export async function updateAppointmentStatus(
  clinicId: string,
  id: string,
  input: PatchAppointmentInput,
  permissions: readonly Permission[],
) {
  const existing = await prisma.appointment.findUnique({
    where: { id },
    include: {
      clinic: { select: { timezone: true, reminder24h: true, reminder1h: true } },
      doctor: { select: { id: true, name: true } },
    },
  })

  if (!existing || existing.clinicId !== clinicId) {
    throw AppError.notFound('Appointment not found')
  }

  const tz = existing.clinic.timezone || CLINIC_TZ
  let updated: AppointmentWithRelations

  switch (input.action) {
    case 'check_in': {
      if (existing.status !== 'booked') {
        throw AppError.badRequest('Only booked appointments can be checked in')
      }
      const token =
        existing.token ?? (await allocateDoctorToken(clinicId, existing.doctorId, new Date(), tz))
      updated = await prisma.appointment.update({
        where: { id },
        data: {
          status: 'checked_in',
          checkedInAt: new Date(),
          token,
        },
        include: APPOINTMENT_INCLUDE,
      })
      break
    }

    case 'undo_check_in': {
      if (existing.status !== 'checked_in') {
        throw AppError.badRequest('Only checked-in appointments can undo check-in')
      }
      updated = await prisma.appointment.update({
        where: { id },
        data: {
          status: 'booked',
          checkedInAt: null,
        },
        include: APPOINTMENT_INCLUDE,
      })
      break
    }

    case 'no_show': {
      if (existing.status !== 'booked') {
        throw AppError.badRequest('Only booked appointments can be marked no-show')
      }
      updated = await prisma.appointment.update({
        where: { id },
        data: { status: 'no_show' },
        include: APPOINTMENT_INCLUDE,
      })
      const day = formatInTimeZone(existing.startAt, tz, 'yyyy-MM-dd')
      await invalidateSlotCache(existing.doctorId, day)
      await removeAppointmentReminders(existing.id)
      break
    }

    case 'cancel': {
      if (existing.status !== 'booked' && existing.status !== 'checked_in') {
        throw AppError.badRequest('Only booked or checked-in appointments can be cancelled')
      }
      updated = await prisma.appointment.update({
        where: { id },
        data: {
          status: 'cancelled',
          ...(existing.paymentStatus === 'paid' ? { paymentStatus: 'refunded' } : {}),
        },
        include: APPOINTMENT_INCLUDE,
      })
      const day = formatInTimeZone(existing.startAt, tz, 'yyyy-MM-dd')
      await invalidateSlotCache(existing.doctorId, day)
      await removeAppointmentReminders(existing.id)

      enqueueNotification({
        clinicId,
        template: 'appointment_cancelled',
        channels: ['whatsapp', 'email'],
        recipientType: 'patient',
        recipientId: existing.patientId,
        vars: { appointmentId: existing.id, doctorName: existing.doctor.name },
      }).catch(() => undefined)
      break
    }

    case 'reschedule': {
      if (existing.status !== 'booked') {
        throw AppError.badRequest('Only booked appointments can be rescheduled')
      }
      const newStart = new Date(input.start!)
      const newDay = formatInTimeZone(newStart, tz, 'yyyy-MM-dd')
      const slots = await getAvailableSlots({
        clinicId,
        doctorId: existing.doctorId,
        day: newDay,
        type: existing.type,
      })
      const matchingSlot = slots.find(
        (s) => new Date(s.start).getTime() === newStart.getTime() && s.available,
      )
      if (!matchingSlot) {
        throw AppError.conflict('This slot is no longer available', 'SLOT_TAKEN')
      }
      const newEnd = new Date(matchingSlot.end)
      try {
        updated = await prisma.appointment.update({
          where: { id },
          data: {
            startAt: newStart,
            endAt: newEnd,
          },
          include: APPOINTMENT_INCLUDE,
        })
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw AppError.conflict('This slot is already booked', 'SLOT_TAKEN')
        }
        throw err
      }

      const oldDay = formatInTimeZone(existing.startAt, tz, 'yyyy-MM-dd')
      await invalidateSlotCache(existing.doctorId, oldDay)
      if (newDay !== oldDay) {
        await invalidateSlotCache(existing.doctorId, newDay)
      }
      await removeAppointmentReminders(existing.id)
      await scheduleAppointmentReminders({
        clinicId,
        appointmentId: existing.id,
        patientId: existing.patientId,
        doctorId: existing.doctorId,
        startAt: newStart,
        reminder24h: existing.clinic.reminder24h,
        reminder1h: existing.clinic.reminder1h,
      })

      enqueueNotification({
        clinicId,
        template: 'appointment_rescheduled',
        channels: ['whatsapp', 'email'],
        recipientType: 'patient',
        recipientId: existing.patientId,
        vars: {
          appointmentId: existing.id,
          doctorName: existing.doctor.name,
          start: newStart.toISOString(),
        },
      }).catch(() => undefined)
      break
    }
  }

  emitToClinic(clinicId, {
    type: 'appointments.changed',
    clinicId,
    appointmentId: updated.id,
  })
  emitToClinic(clinicId, {
    type: 'queue.changed',
    clinicId,
    doctorId: updated.doctorId,
  })

  return formatAppointmentDto(updated, permissions)
}

export async function createWalkIn(
  clinicId: string,
  input: WalkInInput,
  permissions: readonly Permission[],
  auditCtx: AuditContext,
) {
  const doctor = await prisma.doctor.findUnique({
    where: { id: input.doctorId },
    include: { clinic: { select: { timezone: true } } },
  })
  if (!doctor || doctor.clinicId !== clinicId || !doctor.active) {
    throw AppError.notFound('Doctor not found')
  }

  let patientId = input.patientId
  if (!patientId && input.newPatient) {
    const createdPatient = await createPatient(
      clinicId,
      { ...input.newPatient, force: true },
      permissions,
      auditCtx,
    )
    patientId = createdPatient.id as string
  }

  const patient = await prisma.patient.findUnique({ where: { id: patientId! } })
  if (!patient || patient.clinicId !== clinicId) {
    throw AppError.notFound('Patient not found')
  }

  const now = new Date()
  const endAt = new Date(now.getTime() + doctor.slotMinutes * 60_000)
  const tz = doctor.clinic.timezone || CLINIC_TZ
  const token = await allocateDoctorToken(clinicId, doctor.id, now, tz)

  const created = await prisma.appointment.create({
    data: {
      clinicId,
      doctorId: doctor.id,
      patientId: patient.id,
      startAt: now,
      endAt,
      type: 'clinic',
      status: 'checked_in',
      source: 'walk_in',
      token,
      checkedInAt: now,
      paymentStatus: 'unpaid',
      fee: doctor.feeClinic,
    },
    include: APPOINTMENT_INCLUDE,
  })

  emitToClinic(clinicId, {
    type: 'appointments.changed',
    clinicId,
    appointmentId: created.id,
  })
  emitToClinic(clinicId, {
    type: 'queue.changed',
    clinicId,
    doctorId: doctor.id,
  })

  enqueueNotification({
    clinicId,
    template: 'walk_in_token',
    channels: ['whatsapp', 'email'],
    recipientType: 'patient',
    recipientId: patient.id,
    vars: {
      token,
      fee: doctor.feeClinic,
      doctorName: doctor.name,
    },
  }).catch(() => undefined)

  return formatAppointmentDto(created, permissions)
}

/**
 * BE-019: Marks booked appointments whose start_at + graceMinutes has passed as `no_show`.
 */
export async function markExpiredNoShows(graceMinutes = 30): Promise<number> {
  const cutoff = new Date(Date.now() - graceMinutes * 60_000)
  const stale = await prisma.appointment.findMany({
    where: {
      status: 'booked',
      startAt: { lt: cutoff },
    },
    select: {
      id: true,
      clinicId: true,
      doctorId: true,
    },
    take: 200,
  })

  if (stale.length === 0) return 0

  const ids = stale.map((s) => s.id)
  await prisma.appointment.updateMany({
    where: { id: { in: ids }, status: 'booked' },
    data: { status: 'no_show' },
  })

  const clinics = new Set(stale.map((s) => s.clinicId))
  for (const clinicId of clinics) {
    emitToClinic(clinicId, { type: 'appointments.changed', clinicId })
    emitToClinic(clinicId, { type: 'queue.changed', clinicId })
  }

  return stale.length
}

/**
 * Releases expired SlotHold rows and cancels expired held/pending_payment appointments.
 */
export async function releaseExpiredHolds(): Promise<number> {
  const now = new Date()
  const [deletedHolds, expiredAppts] = await Promise.all([
    prisma.slotHold.deleteMany({
      where: { expiresAt: { lte: now } },
    }),
    prisma.appointment.findMany({
      where: {
        status: { in: ['held', 'pending_payment'] },
        holdExpiresAt: { lte: now },
      },
      select: { id: true, doctorId: true },
      take: 200,
    }),
  ])

  if (expiredAppts.length > 0) {
    await prisma.appointment.updateMany({
      where: { id: { in: expiredAppts.map((a) => a.id) } },
      data: { status: 'cancelled' },
    })
    for (const doctorId of new Set(expiredAppts.map((a) => a.doctorId))) {
      await invalidateSlotCache(doctorId)
    }
  }

  return deletedHolds.count + expiredAppts.length
}
