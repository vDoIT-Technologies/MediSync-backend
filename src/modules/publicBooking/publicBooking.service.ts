import { Prisma } from '@prisma/client'
import { formatInTimeZone } from 'date-fns-tz'
import Razorpay from 'razorpay'
import { prisma } from '../../config/db.js'
import { env } from '../../config/env.js'
import { redis } from '../../config/redis.js'
import { AppError } from '../../utils/error.js'
import { getAvailableSlots, invalidateSlotCache } from '../slots/slots.service.js'
import type { CreateHoldInput, CreatePatientBookingInput } from './publicBooking.schemas.js'

const CLINIC_TZ = 'Asia/Kolkata'
const HOLD_TTL_MS = 10 * 60_000
const PUBLIC_CLINIC_CACHE_TTL = 60

function createRazorpayClient(): Razorpay | null {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return null
  }
  return new Razorpay({
    key_id: env.RAZORPAY_KEY_ID,
    key_secret: env.RAZORPAY_KEY_SECRET,
  })
}

async function createGatewayOrder(amountPaise: number, receipt: string): Promise<string> {
  const client = createRazorpayClient()
  if (!client) {
    // Local dev / test fallback when Razorpay test keys are not configured
    return `order_dev_${receipt}`
  }
  const order = await client.orders.create({
    amount: amountPaise,
    currency: 'INR',
    receipt,
  })
  return order.id
}

export async function getPublicClinicBySlug(slug: string) {
  const cacheKey = `public:clinic:${slug}`
  if (redis.status === 'ready') {
    try {
      const cached = await redis.get(cacheKey)
      if (cached) return JSON.parse(cached)
    } catch {
      // Fall through to DB
    }
  }

  const clinic = await prisma.clinic.findUnique({
    where: { slug },
    include: {
      doctors: {
        where: { active: true },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          name: true,
          specialty: true,
          qualification: true,
          feeClinic: true,
          feeVideo: true,
          slotMinutes: true,
          bio: true,
          signatureFileId: true,
          color: true,
        },
      },
    },
  })

  if (!clinic || !clinic.onboardingDone) {
    throw AppError.notFound('Clinic not found')
  }

  const payload = {
    clinic: {
      id: clinic.id,
      slug: clinic.slug,
      name: clinic.name,
      phone: clinic.phone,
      email: clinic.email,
      address: clinic.address,
      city: clinic.city,
      about: clinic.about,
      logoFileId: clinic.logoFileId,
      letterheadNote: clinic.letterheadNote,
      cancellationWindowHours: clinic.cancellationWindowHours,
      refundPercentInsideWindow: clinic.refundPercentInsideWindow,
      refundPercentOutsideWindow: clinic.refundPercentOutsideWindow,
    },
    doctors: clinic.doctors,
  }

  if (redis.status === 'ready') {
    try {
      await redis.set(cacheKey, JSON.stringify(payload), 'EX', PUBLIC_CLINIC_CACHE_TTL)
    } catch {
      // Ignore cache write errors
    }
  }

  return payload
}

export async function getPublicClinicSlots(
  slug: string,
  params: { doctorId: string; day: string; type?: 'clinic' | 'video'; holdId?: string },
) {
  const clinic = await prisma.clinic.findUnique({
    where: { slug },
    select: { id: true, onboardingDone: true },
  })
  if (!clinic || !clinic.onboardingDone) {
    throw AppError.notFound('Clinic not found')
  }

  return getAvailableSlots({
    clinicId: clinic.id,
    doctorId: params.doctorId,
    day: params.day,
    type: params.type,
    holdId: params.holdId,
  })
}

export async function createSlotHold(slug: string, input: CreateHoldInput) {
  const clinic = await prisma.clinic.findUnique({
    where: { slug },
    select: { id: true, onboardingDone: true, timezone: true },
  })
  if (!clinic || !clinic.onboardingDone) {
    throw AppError.notFound('Clinic not found')
  }

  const doctor = await prisma.doctor.findUnique({ where: { id: input.doctorId } })
  if (!doctor || doctor.clinicId !== clinic.id || !doctor.active) {
    throw AppError.notFound('Doctor not found')
  }

  if (input.previousHoldId) {
    const prev = await prisma.slotHold.findUnique({ where: { id: input.previousHoldId } })
    if (prev && prev.clinicId === clinic.id) {
      await prisma.slotHold.delete({ where: { id: prev.id } }).catch(() => undefined)
      const prevDay = formatInTimeZone(prev.startAt, clinic.timezone || CLINIC_TZ, 'yyyy-MM-dd')
      await invalidateSlotCache(prev.doctorId, prevDay)
    }
  }

  const startAt = new Date(input.start)
  const day = formatInTimeZone(startAt, clinic.timezone || CLINIC_TZ, 'yyyy-MM-dd')
  const slots = await getAvailableSlots({
    clinicId: clinic.id,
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
  const now = new Date()
  const expiresAt = new Date(now.getTime() + HOLD_TTL_MS)

  const hold = await prisma.$transaction(async (tx) => {
    const [existingAppt, existingHold] = await Promise.all([
      tx.appointment.findFirst({
        where: {
          doctorId: doctor.id,
          startAt,
          status: { in: ['held', 'pending_payment', 'booked', 'checked_in', 'in_consultation'] },
          OR: [{ holdExpiresAt: null }, { holdExpiresAt: { gt: now } }],
        },
      }),
      tx.slotHold.findFirst({
        where: {
          doctorId: doctor.id,
          startAt,
          expiresAt: { gt: now },
        },
      }),
    ])

    if (existingAppt || existingHold) {
      throw AppError.conflict('This slot is no longer available', 'SLOT_TAKEN')
    }

    return tx.slotHold.create({
      data: {
        clinicId: clinic.id,
        doctorId: doctor.id,
        startAt,
        endAt,
        type: input.type,
        expiresAt,
      },
    })
  })

  await invalidateSlotCache(doctor.id, day)

  return {
    holdId: hold.id,
    expiresAt: hold.expiresAt.toISOString(),
  }
}

export async function createPatientBooking(
  clinicId: string,
  sessionPhone: string,
  input: CreatePatientBookingInput,
  ip?: string,
) {
  const hold = await prisma.slotHold.findUnique({
    where: { id: input.holdId },
    include: {
      doctor: true,
      clinic: { select: { timezone: true } },
    },
  })

  if (!hold || hold.clinicId !== clinicId) {
    throw AppError.notFound('Slot hold not found')
  }

  const now = new Date()
  if (hold.expiresAt <= now) {
    await prisma.slotHold.delete({ where: { id: hold.id } }).catch(() => undefined)
    throw AppError.gone('Your slot hold has expired. Please pick a slot again.', 'HOLD_EXPIRED')
  }

  if (hold.type === 'video' && input.consent !== true) {
    throw AppError.badRequest('Teleconsultation consent is required for video bookings', {
      consent: 'Consent is required for video consultations',
    })
  }

  const fee = hold.type === 'video' ? hold.doctor.feeVideo : hold.doctor.feeClinic
  const paymentHoldExpiresAt = new Date(now.getTime() + HOLD_TTL_MS)

  const appointment = await prisma.$transaction(async (tx) => {
    let patientId = input.patientId
    if (patientId) {
      const existingPatient = await tx.patient.findUnique({ where: { id: patientId } })
      if (!existingPatient || existingPatient.clinicId !== clinicId) {
        throw AppError.notFound('Patient not found')
      }
      if (existingPatient.phone !== sessionPhone) {
        throw AppError.forbidden('You can only book for family members on your phone number')
      }
    } else if (input.newPatient) {
      const created = await tx.patient.create({
        data: {
          clinicId,
          name: input.newPatient.name.trim(),
          phone: sessionPhone,
          dob: input.newPatient.dob ?? null,
          gender: input.newPatient.gender,
          email: input.newPatient.email ? input.newPatient.email : null,
          allergiesEnc: JSON.stringify([]),
          conditionsEnc: JSON.stringify([]),
        },
      })
      patientId = created.id
    }

    let createdAppt
    try {
      createdAppt = await tx.appointment.create({
        data: {
          clinicId,
          doctorId: hold.doctorId,
          patientId: patientId!,
          startAt: hold.startAt,
          endAt: hold.endAt,
          type: hold.type,
          status: 'pending_payment',
          source: 'online',
          holdExpiresAt: paymentHoldExpiresAt,
          paymentStatus: 'unpaid',
          fee,
          consentAt: input.consent ? now : null,
          reason: input.reason ?? null,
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
      })
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw AppError.conflict('This slot is already booked', 'SLOT_TAKEN')
      }
      throw err
    }

    await tx.slotHold.delete({ where: { id: hold.id } })

    if (input.consent) {
      await tx.consent.create({
        data: {
          patientId: patientId!,
          type: 'teleconsult',
          version: '1.0',
          ip: ip ?? null,
          givenAt: now,
        },
      })
    }

    return createdAppt
  })

  const orderId = await createGatewayOrder(fee, appointment.id)
  await prisma.paymentOrder.create({
    data: {
      appointmentId: appointment.id,
      razorpayOrderId: orderId,
      amount: fee,
      currency: 'INR',
      status: 'created',
    },
  })

  const day = formatInTimeZone(hold.startAt, hold.clinic.timezone || CLINIC_TZ, 'yyyy-MM-dd')
  await invalidateSlotCache(hold.doctorId, day)

  return {
    appointment: {
      id: appointment.id,
      clinicId: appointment.clinicId,
      doctorId: appointment.doctorId,
      patientId: appointment.patientId,
      start: appointment.startAt.toISOString(),
      end: appointment.endAt.toISOString(),
      type: appointment.type,
      status: appointment.status,
      source: appointment.source,
      token: appointment.token,
      checkedInAt: appointment.checkedInAt?.toISOString() ?? null,
      paymentStatus: appointment.paymentStatus,
      fee: appointment.fee,
      consentAt: appointment.consentAt?.toISOString() ?? null,
      reason: appointment.reason ?? undefined,
      createdAt: appointment.createdAt.toISOString(),
      patient: {
        ...appointment.patient,
        allergies: [],
      },
      doctor: appointment.doctor,
    },
    order: {
      orderId,
      amount: fee,
      currency: 'INR',
    },
  }
}
