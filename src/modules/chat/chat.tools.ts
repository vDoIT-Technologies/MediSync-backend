import { tool } from 'ai'
import { z } from 'zod'
import { prisma } from '../../config/db.js'
import { getPublicClinicBySlug } from '../publicBooking/publicBooking.service.js'
import { getAvailableSlots } from '../slots/slots.service.js'
import type { ChatAction } from './chat.schemas.js'

export interface PublicClinicInfoResult {
  clinic: {
    id: string
    slug: string
    name: string
    phone: string
    address: string
    city: string
    about?: string | null
    letterheadNote?: string | null
    cancellationWindowHours?: number
    refundPercentInsideWindow?: number
    refundPercentOutsideWindow?: number
  }
  doctors: Array<{
    id: string
    name: string
    specialty: string
    qualification: string
    feeClinic: number
    feeVideo: number
    slotMinutes: number
    bio?: string | null
  }>
}

export interface PatientAppointmentSummary {
  id: string
  patientName: string
  doctorName: string
  specialty: string
  type: 'clinic' | 'video'
  status: string
  start: string
  end: string
  canJoinCall: boolean
  canManage: boolean
}

/**
 * Interface for reading non-clinical appointment summaries for the logged-in patient's phone.
 * Never returns diagnosis, prescriptions, reports, or clinical notes.
 */
export interface PatientAppointmentsReader {
  listByPhone(clinicId: string, phone: string): Promise<PatientAppointmentSummary[]>
}

export const prismaPatientAppointmentsReader: PatientAppointmentsReader = {
  async listByPhone(clinicId: string, phone: string): Promise<PatientAppointmentSummary[]> {
    const now = new Date()
    const rows = await prisma.appointment.findMany({
      where: {
        clinicId,
        patient: { phone },
        status: { notIn: ['held', 'pending_payment'] },
      },
      include: {
        patient: { select: { name: true } },
        doctor: { select: { name: true, specialty: true } },
      },
      orderBy: { startAt: 'asc' },
      take: 15,
    })

    return rows.map((a) => {
      const joinOpensAt = a.startAt.getTime() - 15 * 60_000
      const joinClosesAt = a.endAt.getTime() + 30 * 60_000
      const isUpcomingActive = a.status === 'booked' || a.status === 'checked_in' || a.status === 'in_consultation'
      const canJoinCall =
        a.type === 'video' &&
        isUpcomingActive &&
        a.paymentStatus === 'paid' &&
        now.getTime() >= joinOpensAt &&
        now.getTime() <= joinClosesAt
      const canManage = a.status === 'booked' && a.startAt > now

      return {
        id: a.id,
        patientName: a.patient.name.split(' ')[0] ?? a.patient.name,
        doctorName: a.doctor.name,
        specialty: a.doctor.specialty,
        type: a.type,
        status: a.status,
        start: a.startAt.toISOString(),
        end: a.endAt.toISOString(),
        canJoinCall,
        canManage,
      }
    })
  },
}

/**
 * Development-only dummy appointments reader when no DB appointments are available.
 * Clearly marked for development only.
 */
export function createDummyPatientAppointmentsReader(): PatientAppointmentsReader {
  return {
    async listByPhone(): Promise<PatientAppointmentSummary[]> {
      const start = new Date(Date.now() + 60 * 60_000)
      const end = new Date(start.getTime() + 15 * 60_000)
      return [
        {
          id: 'appt_dummy_dev_1',
          patientName: 'Demo',
          doctorName: 'Dr. Ananya Rao',
          specialty: 'General Physician',
          type: 'video',
          status: 'booked',
          start: start.toISOString(),
          end: end.toISOString(),
          canJoinCall: false,
          canManage: true,
        },
      ]
    },
  }
}

export interface ChatToolsDeps {
  getClinicBySlug?: (slug: string) => Promise<PublicClinicInfoResult>
  getSlots?: typeof getAvailableSlots
  appointmentsReader?: PatientAppointmentsReader
}

export function buildChatTools(params: {
  clinicId: string
  slug: string
  patientPhone?: string
  deps?: ChatToolsDeps
}) {
  const getClinic: (slug: string) => Promise<PublicClinicInfoResult> =
    params.deps?.getClinicBySlug ?? getPublicClinicBySlug
  const getSlots = params.deps?.getSlots ?? getAvailableSlots
  const appointmentsReader = params.deps?.appointmentsReader ?? prismaPatientAppointmentsReader

  const collectedActions: ChatAction[] = []

  const get_clinic_info = tool({
    description: 'Get public information about this clinic (name, address, timings, cancellation policy).',
    inputSchema: z.object({}),
    execute: async () => {
      const data = await getClinic(params.slug)
      return {
        name: data.clinic.name,
        address: data.clinic.address,
        city: data.clinic.city,
        phone: data.clinic.phone,
        about: data.clinic.about ?? null,
        timingsNote: data.clinic.letterheadNote ?? null,
        cancellationWindowHours: data.clinic.cancellationWindowHours ?? 4,
        refundPercentInsideWindow: data.clinic.refundPercentInsideWindow ?? 50,
        refundPercentOutsideWindow: data.clinic.refundPercentOutsideWindow ?? 100,
      }
    },
  })

  const list_doctors = tool({
    description: 'List active doctors at this clinic with their specialties and consultation fees in INR.',
    inputSchema: z.object({}),
    execute: async () => {
      const data = await getClinic(params.slug)
      return data.doctors.map((d) => ({
        id: d.id,
        name: d.name,
        specialty: d.specialty,
        qualification: d.qualification,
        feeClinicInr: Math.round(d.feeClinic / 100),
        feeVideoInr: Math.round(d.feeVideo / 100),
        slotMinutes: d.slotMinutes,
        bio: d.bio ?? null,
      }))
    },
  })

  const get_available_slots = tool({
    description: 'Check free appointment slots for a specific doctor on a given YYYY-MM-DD date and consultation type.',
    inputSchema: z.object({
      doctorId: z.string().min(1),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'day must be YYYY-MM-DD'),
      type: z.enum(['clinic', 'video']),
    }),
    execute: async ({ doctorId, day, type }) => {
      const clinicData = await getClinic(params.slug)
      const belongs = clinicData.doctors.some((d) => d.id === doctorId)
      if (!belongs) {
        return { error: 'Doctor not found in this clinic', slots: [] }
      }

      const slots = await getSlots({
        clinicId: params.clinicId,
        doctorId,
        day,
        type,
      })

      const freeSlots = slots.filter((s) => s.available).slice(0, 12)
      for (const s of freeSlots.slice(0, 3)) {
        collectedActions.push({
          kind: 'BOOK',
          doctorId,
          day,
          start: s.start,
          type,
        })
      }

      return {
        doctorId,
        day,
        type,
        freeSlots: freeSlots.map((s) => ({ start: s.start, end: s.end })),
      }
    },
  })

  const baseTools = {
    get_clinic_info,
    list_doctors,
    get_available_slots,
  }

  if (!params.patientPhone) {
    return { tools: baseTools, getCollectedActions: () => collectedActions }
  }

  const phone = params.patientPhone
  const get_my_appointments = tool({
    description: "List the logged-in patient's family appointments at this clinic (non-clinical summary only).",
    inputSchema: z.object({}),
    execute: async () => {
      const appointments = await appointmentsReader.listByPhone(params.clinicId, phone)
      for (const appt of appointments) {
        if (appt.canJoinCall) {
          collectedActions.push({ kind: 'JOIN_CALL', appointmentId: appt.id })
        }
        if (appt.canManage) {
          collectedActions.push({ kind: 'MANAGE', appointmentId: appt.id })
        }
      }
      return appointments
    },
  })

  return {
    tools: {
      ...baseTools,
      get_my_appointments,
    },
    getCollectedActions: () => collectedActions,
  }
}
