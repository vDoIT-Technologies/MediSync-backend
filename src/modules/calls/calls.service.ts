import { randomBytes } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '../../config/db.js'
import {
  emitCallSignal as defaultEmitCallSignal,
  emitToClinic as defaultEmitToClinic,
  type CallSignalPayload,
} from '../../services/realtime.service.js'
import { AppError } from '../../utils/error.js'
import { signCallAccessToken } from '../auth/jwt.js'
import {
  buildIceServers,
  type CallStatsInput,
  type EndCallInput,
  type IceServerConfig,
} from './calls.schemas.js'

const JOIN_EARLY_MS = 15 * 60_000
const JOIN_LATE_MS = 30 * 60_000
const JOINABLE_STATUSES = new Set(['booked', 'checked_in', 'in_consultation'])

export type CallCaller =
  | { kind: 'staff'; userId: string; clinicId: string; canWriteVisit: boolean }
  | { kind: 'patient'; phone: string; clinicId: string }

export interface CallInfoDto {
  appointment: {
    id: string
    clinicId: string
    doctorId: string
    patientId: string
    start: string
    end: string
    type: 'video' | 'clinic'
    status: string
    source: string
    token: number | null
    checkedInAt: string | null
    paymentStatus: string
    fee: number
    consentAt: string | null
    reason: string | null
    createdAt: string
    doctor: {
      id: string
      name: string
      specialty: string
      qualification: string
      color: string
    }
    patient: {
      id: string
      name: string
      phone: string
      ageYears: number | null
      gender: string
      allergies: string[]
      conditions: string[]
    }
    visitId: string | null
  }
  joinOpensAt: string
  canJoin: boolean
  consentGiven: boolean
  clinicName: string
}

export interface CallTokenDto {
  token: string
  url: string
  room: string
  identity: string
  role: 'doctor' | 'patient'
  iceServers: IceServerConfig[]
}

export interface CallsServiceDeps {
  emitToClinic?: (clinicId: string, appointmentId?: string) => void
  emitCallSignal?: (room: string, signal: CallSignalPayload) => void
}

function splitEncryptedList(value: string | null | undefined): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    if (Array.isArray(parsed)) return parsed.map(String)
  } catch {
    /* fallback to comma-separated */
  }
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function generateRoomName(appointmentId: string): string {
  return `ms_${appointmentId}_${randomBytes(6).toString('hex')}`
}

export function createCallsService(
  db: PrismaClient = defaultPrisma as unknown as PrismaClient,
  deps: CallsServiceDeps = {},
) {
  const emitAppointmentsChanged =
    deps.emitToClinic ??
    ((clinicId: string, appointmentId?: string) =>
      defaultEmitToClinic(clinicId, { type: 'appointments.changed', clinicId, appointmentId }))
  const emitCallSignal = deps.emitCallSignal ?? defaultEmitCallSignal

  async function loadAuthorizedVideoAppointment(appointmentId: string, caller: CallCaller) {
    const appt = await db.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        clinic: { select: { name: true } },
        doctor: {
          select: { id: true, name: true, specialty: true, qualification: true, color: true },
        },
        patient: {
          select: {
            id: true,
            name: true,
            phone: true,
            ageYears: true,
            gender: true,
            allergiesEnc: true,
            conditionsEnc: true,
          },
        },
        visit: { select: { id: true } },
        videoSession: true,
      },
    })

    if (!appt || appt.type !== 'video' || appt.clinicId !== caller.clinicId) {
      throw AppError.notFound('Video appointment not found', 'NOT_FOUND')
    }

    if (caller.kind === 'staff') {
      if (!caller.canWriteVisit) {
        throw AppError.forbidden('Only doctors can access video consultations', 'FORBIDDEN')
      }
    } else if (appt.patient.phone !== caller.phone) {
      throw AppError.notFound('Video appointment not found', 'NOT_FOUND')
    }

    return appt
  }

  async function ensureVideoSession(appointmentId: string, existingRoom?: string | null) {
    if (existingRoom) {
      const existing = await db.videoSession.findUnique({ where: { appointmentId } })
      if (existing) return existing
    }
    return db.videoSession.upsert({
      where: { appointmentId },
      create: {
        appointmentId,
        roomName: generateRoomName(appointmentId),
      },
      update: {},
    })
  }

  async function getCallInfo(appointmentId: string, caller: CallCaller): Promise<CallInfoDto> {
    const appt = await loadAuthorizedVideoAppointment(appointmentId, caller)
    const joinOpensAtMs = appt.startAt.getTime() - JOIN_EARLY_MS
    const canJoin = Date.now() >= joinOpensAtMs && JOINABLE_STATUSES.has(appt.status)

    return {
      appointment: {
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
        checkedInAt: appt.checkedInAt ? appt.checkedInAt.toISOString() : null,
        paymentStatus: appt.paymentStatus,
        fee: appt.fee,
        consentAt: appt.consentAt ? appt.consentAt.toISOString() : null,
        reason: appt.reason,
        createdAt: appt.createdAt.toISOString(),
        doctor: appt.doctor,
        patient: {
          id: appt.patient.id,
          name: appt.patient.name,
          phone: appt.patient.phone,
          ageYears: appt.patient.ageYears,
          gender: appt.patient.gender,
          allergies:
            caller.kind === 'staff' ? splitEncryptedList(appt.patient.allergiesEnc) : [],
          conditions:
            caller.kind === 'staff' ? splitEncryptedList(appt.patient.conditionsEnc) : [],
        },
        visitId: appt.visit?.id ?? null,
      },
      joinOpensAt: new Date(joinOpensAtMs).toISOString(),
      canJoin,
      consentGiven: appt.consentAt !== null,
      clinicName: appt.clinic.name,
    }
  }

  async function recordConsent(
    appointmentId: string,
    caller: Extract<CallCaller, { kind: 'patient' }>,
    ip?: string,
  ): Promise<void> {
    const appt = await loadAuthorizedVideoAppointment(appointmentId, caller)
    const now = new Date()

    await db.$transaction(async (tx) => {
      await tx.appointment.update({
        where: { id: appt.id },
        data: { consentAt: now },
      })
      await tx.consent.create({
        data: {
          patientId: appt.patientId,
          type: 'teleconsult',
          version: '1.0',
          ip: ip ?? null,
          givenAt: now,
        },
      })
    })
  }

  async function markWaiting(
    appointmentId: string,
    caller: Extract<CallCaller, { kind: 'patient' }>,
  ): Promise<void> {
    const appt = await loadAuthorizedVideoAppointment(appointmentId, caller)
    const now = new Date()

    if (appt.status === 'booked') {
      await db.appointment.update({
        where: { id: appt.id },
        data: { status: 'checked_in', checkedInAt: now },
      })
      emitAppointmentsChanged(appt.clinicId, appt.id)
    }

    const session = await ensureVideoSession(appt.id, appt.videoSession?.roomName)
    await db.videoSession.update({
      where: { id: session.id },
      data: { patientJoinedAt: now },
    })
  }

  async function issueCallToken(
    appointmentId: string,
    caller: CallCaller,
  ): Promise<CallTokenDto> {
    const appt = await loadAuthorizedVideoAppointment(appointmentId, caller)
    const nowMs = Date.now()
    const windowStart = appt.startAt.getTime() - JOIN_EARLY_MS
    const windowEnd = appt.endAt.getTime() + JOIN_LATE_MS

    if (!JOINABLE_STATUSES.has(appt.status) || nowMs < windowStart || nowMs > windowEnd) {
      throw AppError.forbidden(
        'The call can be joined from 15 minutes before the appointment.',
        'JOIN_WINDOW_CLOSED',
      )
    }

    if (caller.kind === 'patient' && !appt.consentAt) {
      throw AppError.forbidden(
        'Teleconsultation consent is required before joining the call.',
        'FORBIDDEN',
      )
    }

    const session = await ensureVideoSession(appt.id, appt.videoSession?.roomName)
    const role: 'doctor' | 'patient' = caller.kind === 'staff' ? 'doctor' : 'patient'
    const subject = caller.kind === 'staff' ? caller.userId : caller.phone
    const identity = `${role}:${subject}`

    if (role === 'doctor') {
      await db.videoSession.update({
        where: { id: session.id },
        data: { doctorJoinedAt: new Date() },
      })
    }

    const token = signCallAccessToken({
      subject,
      role,
      appointmentId: appt.id,
      clinicId: appt.clinicId,
      room: session.roomName,
      ttlMinutes: 60,
    })

    return {
      token,
      url: '/calls',
      room: session.roomName,
      identity,
      role,
      iceServers: buildIceServers(),
    }
  }

  async function admitPatient(
    appointmentId: string,
    caller: Extract<CallCaller, { kind: 'staff' }>,
  ): Promise<void> {
    const appt = await loadAuthorizedVideoAppointment(appointmentId, caller)
    if (!JOINABLE_STATUSES.has(appt.status)) {
      throw AppError.conflict('Appointment is not active', 'CONFLICT')
    }

    const now = new Date()
    const session = await ensureVideoSession(appt.id, appt.videoSession?.roomName)

    await db.videoSession.update({
      where: { id: session.id },
      data: {
        admittedAt: now,
        startedAt: session.startedAt ?? now,
      },
    })

    if (appt.status === 'booked' || appt.status === 'checked_in') {
      await db.appointment.update({
        where: { id: appt.id },
        data: { status: 'in_consultation' },
      })
      emitAppointmentsChanged(appt.clinicId, appt.id)
    }
  }

  async function endCall(
    appointmentId: string,
    caller: Extract<CallCaller, { kind: 'staff' }>,
    input: EndCallInput,
  ): Promise<void> {
    const appt = await loadAuthorizedVideoAppointment(appointmentId, caller)
    const now = new Date()
    const session = await ensureVideoSession(appt.id, appt.videoSession?.roomName)

    await db.videoSession.update({
      where: { id: session.id },
      data: {
        endedAt: now,
        endReason: input.reason,
      },
    })

    emitCallSignal(session.roomName, { type: 'end' })
  }

  async function recordStats(
    appointmentId: string,
    caller: CallCaller,
    input: CallStatsInput,
  ): Promise<void> {
    const appt = await loadAuthorizedVideoAppointment(appointmentId, caller)
    const session = await ensureVideoSession(appt.id, appt.videoSession?.roomName)
    const roleKey = caller.kind === 'staff' ? 'doctor' : 'patient'
    const existingQuality =
      session.quality && typeof session.quality === 'object' && !Array.isArray(session.quality)
        ? (session.quality as Record<string, unknown>)
        : {}

    const nextQuality = {
      ...existingQuality,
      [roleKey]: {
        rttMs: input.rttMs,
        reconnects: input.reconnects,
        ok: input.ok,
        at: new Date().toISOString(),
      },
    }

    await db.videoSession.update({
      where: { id: session.id },
      data: { quality: nextQuality as Prisma.InputJsonValue },
    })
  }

  return {
    getCallInfo,
    recordConsent,
    markWaiting,
    issueCallToken,
    admitPatient,
    endCall,
    recordStats,
  }
}

export const callsService = createCallsService()
