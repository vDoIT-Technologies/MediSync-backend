import { format, subDays } from 'date-fns'
import { fromZonedTime } from 'date-fns-tz'
import { prisma } from '../../config/db.js'
import type { StaffUserDto } from '../auth/auth.service.js'
import { invalidateSlotCache } from '../slots/slots.service.js'
import { AppError } from '../../utils/error.js'
import { maskPhone } from '../../utils/tenancy.js'
import type { CreateLeaveInput, UpdateScheduleInput } from './schedules.schemas.js'

const CLINIC_TZ = 'Asia/Kolkata'

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

function assertDoctorSchedulePermission(staffUser: StaffUserDto, doctorId: string): void {
  const isAdmin =
    staffUser.permissions.includes('clinic.manage') ||
    staffUser.permissions.includes('staff.manage')
  if (isAdmin) return
  if (staffUser.role === 'doctor' && staffUser.doctorId === doctorId) return
  throw AppError.forbidden('You can only manage your own schedule')
}

export async function getDoctorSchedule(clinicId: string, doctorId: string) {
  const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } })
  if (!doctor || doctor.clinicId !== clinicId) {
    throw AppError.notFound('Doctor not found')
  }

  const cutoffDate = format(subDays(new Date(), 183), 'yyyy-MM-dd')

  const [blocks, leaves] = await Promise.all([
    prisma.scheduleBlock.findMany({
      where: { doctorId },
      orderBy: [{ weekday: 'asc' }, { start: 'asc' }],
    }),
    prisma.leave.findMany({
      where: {
        doctorId,
        to: { gte: cutoffDate },
      },
      orderBy: { from: 'asc' },
    }),
  ])

  return { blocks, leaves }
}

export async function updateDoctorSchedule(
  clinicId: string,
  doctorId: string,
  input: UpdateScheduleInput,
  staffUser: StaffUserDto,
) {
  const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } })
  if (!doctor || doctor.clinicId !== clinicId) {
    throw AppError.notFound('Doctor not found')
  }

  assertDoctorSchedulePermission(staffUser, doctorId)

  // Validate per weekday: start < end and no overlapping blocks
  const byWeekday = new Map<number, typeof input.blocks>()
  for (const block of input.blocks) {
    if (toMinutes(block.start) >= toMinutes(block.end)) {
      throw AppError.badRequest('Block start time must be before end time', {
        blocks: `Invalid time range ${block.start}-${block.end} on weekday ${block.weekday}`,
      })
    }
    const list = byWeekday.get(block.weekday) ?? []
    list.push(block)
    byWeekday.set(block.weekday, list)
  }

  for (const [, dayBlocks] of byWeekday) {
    const sorted = [...dayBlocks].sort((a, b) => toMinutes(a.start) - toMinutes(b.start))
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!
      const curr = sorted[i]!
      if (toMinutes(curr.start) < toMinutes(prev.end)) {
        throw AppError.badRequest('Time blocks overlap', {
          blocks: 'Time blocks overlap',
        })
      }
    }
  }

  const savedBlocks = await prisma.$transaction(async (tx) => {
    await tx.scheduleBlock.deleteMany({ where: { doctorId } })
    if (input.blocks.length > 0) {
      await tx.scheduleBlock.createMany({
        data: input.blocks.map((b) => ({
          doctorId,
          weekday: b.weekday,
          start: b.start,
          end: b.end,
          mode: b.mode,
          slotMinutes: b.slotMinutes,
        })),
      })
    }
    return tx.scheduleBlock.findMany({
      where: { doctorId },
      orderBy: [{ weekday: 'asc' }, { start: 'asc' }],
    })
  })

  await invalidateSlotCache(doctorId)

  return { blocks: savedBlocks }
}

export async function createDoctorLeave(
  clinicId: string,
  doctorId: string,
  input: CreateLeaveInput,
  staffUser: StaffUserDto,
) {
  const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } })
  if (!doctor || doctor.clinicId !== clinicId) {
    throw AppError.notFound('Doctor not found')
  }

  assertDoctorSchedulePermission(staffUser, doctorId)

  if (input.from > input.to) {
    throw AppError.badRequest('Leave start date must be on or before end date', {
      from: 'from must be <= to',
    })
  }

  const rangeStartUtc = fromZonedTime(`${input.from}T00:00:00`, CLINIC_TZ)
  const rangeEndUtc = fromZonedTime(`${input.to}T23:59:59.999`, CLINIC_TZ)

  const affectedRaw = await prisma.appointment.findMany({
    where: {
      clinicId,
      doctorId,
      status: { in: ['booked', 'checked_in'] },
      startAt: {
        gte: rangeStartUtc,
        lte: rangeEndUtc,
      },
    },
    include: {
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
    },
    orderBy: { startAt: 'asc' },
  })

  const canReadPhone = staffUser.permissions.includes('patient.phone.full')
  const affected = affectedRaw.map((a) => ({
    id: a.id,
    clinicId: a.clinicId,
    doctorId: a.doctorId,
    patientId: a.patientId,
    start: a.startAt.toISOString(),
    end: a.endAt.toISOString(),
    type: a.type,
    status: a.status,
    source: a.source,
    token: a.token,
    checkedInAt: a.checkedInAt?.toISOString() ?? null,
    paymentStatus: a.paymentStatus,
    fee: a.fee,
    consentAt: a.consentAt?.toISOString() ?? null,
    reason: a.reason,
    createdAt: a.createdAt.toISOString(),
    patient: {
      id: a.patient.id,
      name: a.patient.name,
      phone: canReadPhone ? a.patient.phone : maskPhone(a.patient.phone),
      gender: a.patient.gender,
      ageYears: a.patient.ageYears,
      dob: a.patient.dob,
      allergies: [],
    },
    doctor: a.doctor,
  }))

  if (input.preview) {
    return { leave: null, affected }
  }

  const leave = await prisma.leave.create({
    data: {
      doctorId,
      from: input.from,
      to: input.to,
      reason: input.reason ?? null,
    },
  })

  await invalidateSlotCache(doctorId)

  return { leave, affected }
}

export async function deleteDoctorLeave(
  clinicId: string,
  doctorId: string,
  leaveId: string,
  staffUser: StaffUserDto,
) {
  const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } })
  if (!doctor || doctor.clinicId !== clinicId) {
    throw AppError.notFound('Doctor not found')
  }

  assertDoctorSchedulePermission(staffUser, doctorId)

  const leave = await prisma.leave.findUnique({ where: { id: leaveId } })
  if (!leave || leave.doctorId !== doctorId) {
    throw AppError.notFound('Leave not found')
  }

  await prisma.leave.delete({ where: { id: leaveId } })
  await invalidateSlotCache(doctorId)
}
