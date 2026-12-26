import type { PrismaClient } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { verifyCallAccessToken } from '../../auth/jwt.js'
import { createCallsService } from '../calls.service.js'

interface MemAppointment {
  id: string
  clinicId: string
  doctorId: string
  patientId: string
  startAt: Date
  endAt: Date
  type: 'video' | 'clinic'
  status: string
  source: string
  token: number | null
  checkedInAt: Date | null
  paymentStatus: string
  fee: number
  consentAt: Date | null
  reason: string | null
  createdAt: Date
}

interface MemVideoSession {
  id: string
  appointmentId: string
  roomName: string
  doctorJoinedAt: Date | null
  patientJoinedAt: Date | null
  admittedAt: Date | null
  startedAt: Date | null
  endedAt: Date | null
  endReason: string | null
  quality: Record<string, unknown> | null
}

function createFakeCallsPrisma(startOffsetMin = 0) {
  const now = Date.now()
  const appointments: MemAppointment[] = [
    {
      id: 'apt_vid_1',
      clinicId: 'cln_a',
      doctorId: 'doc_1',
      patientId: 'pat_1',
      startAt: new Date(now + startOffsetMin * 60_000),
      endAt: new Date(now + (startOffsetMin + 30) * 60_000),
      type: 'video',
      status: 'booked',
      source: 'online',
      token: null,
      checkedInAt: null,
      paymentStatus: 'paid',
      fee: 50000,
      consentAt: null,
      reason: 'Fever',
      createdAt: new Date(now - 3600_000),
    },
  ]
  const videoSessions: MemVideoSession[] = []
  const consents: Array<{ patientId: string; type: string; version: string; ip: string | null }> = []
  let seq = 0

  const models = {
    appointment: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const a = appointments.find((x) => x.id === where.id)
        if (!a) return null
        return {
          ...a,
          clinic: { name: 'Sunrise Clinic' },
          doctor: {
            id: 'doc_1',
            name: 'Dr. Ananya Rao',
            specialty: 'General Medicine',
            qualification: 'MBBS',
            color: '#0f766e',
          },
          patient: {
            id: 'pat_1',
            name: 'Meera Iyer',
            phone: '+919800000001',
            ageYears: 38,
            gender: 'female',
            allergiesEnc: 'Penicillin',
            conditionsEnc: 'Hypothyroidism',
          },
          visit: null,
          videoSession: videoSessions.find((v) => v.appointmentId === a.id) ?? null,
        }
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MemAppointment> }) => {
        const a = appointments.find((x) => x.id === where.id)!
        Object.assign(a, data)
        return a
      },
    },
    consent: {
      create: async ({ data }: { data: (typeof consents)[number] }) => {
        consents.push(data)
        return data
      },
    },
    videoSession: {
      findUnique: async ({ where }: { where: { appointmentId: string } }) =>
        videoSessions.find((v) => v.appointmentId === where.appointmentId) ?? null,
      upsert: async ({
        where,
        create,
      }: {
        where: { appointmentId: string }
        create: { appointmentId: string; roomName: string }
      }) => {
        let s = videoSessions.find((v) => v.appointmentId === where.appointmentId)
        if (!s) {
          s = {
            id: `vs_${++seq}`,
            appointmentId: create.appointmentId,
            roomName: create.roomName,
            doctorJoinedAt: null,
            patientJoinedAt: null,
            admittedAt: null,
            startedAt: null,
            endedAt: null,
            endReason: null,
            quality: null,
          }
          videoSessions.push(s)
        }
        return s
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MemVideoSession> }) => {
        const s = videoSessions.find((v) => v.id === where.id)!
        Object.assign(s, data)
        return s
      },
    },
  }

  const db = {
    ...models,
    $transaction: async <T>(fn: (tx: typeof models) => Promise<T>) => fn(models),
  }

  return { db: db as unknown as PrismaClient, appointments, videoSessions, consents }
}

describe('CallsService (Free P2P WebRTC + Socket.IO)', () => {
  it('runs the full video consultation lifecycle: consent, waiting, token, admit, stats, end', async () => {
    const { db, appointments, videoSessions, consents } = createFakeCallsPrisma(0)
    const clinicEvents: string[] = []
    const roomSignals: Array<{ room: string; type: string }> = []

    const service = createCallsService(db, {
      emitToClinic: (clinicId) => clinicEvents.push(clinicId),
      emitCallSignal: (room, signal) => roomSignals.push({ room, type: signal.type }),
    })

    const doctor = { kind: 'staff' as const, userId: 'usr_doc', clinicId: 'cln_a', canWriteVisit: true }
    const patient = { kind: 'patient' as const, phone: '+919800000001', clinicId: 'cln_a' }
    const otherClinicDoctor = { kind: 'staff' as const, userId: 'usr_b', clinicId: 'cln_b', canWriteVisit: true }

    // Cross-clinic doctor gets 404
    await expect(service.getCallInfo('apt_vid_1', otherClinicDoctor)).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    })

    // Patient cannot get a call token before giving teleconsult consent
    await expect(service.issueCallToken('apt_vid_1', patient)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    })

    // Record consent + enter waiting room
    await service.recordConsent('apt_vid_1', patient, '127.0.0.1')
    expect(consents).toHaveLength(1)
    expect(appointments[0]?.consentAt).not.toBeNull()

    await service.markWaiting('apt_vid_1', patient)
    expect(appointments[0]?.status).toBe('checked_in')
    expect(clinicEvents).toEqual(['cln_a'])

    // Both doctor and patient receive signed call tokens with free Google STUN servers & same room
    const docToken = await service.issueCallToken('apt_vid_1', doctor)
    const patToken = await service.issueCallToken('apt_vid_1', patient)
    expect(docToken.room).toBe(patToken.room)
    expect(docToken.iceServers.length).toBeGreaterThan(0)
    expect(verifyCallAccessToken(docToken.token)?.role).toBe('doctor')
    expect(verifyCallAccessToken(patToken.token)?.role).toBe('patient')

    // Admit patient moves status to in_consultation
    await service.admitPatient('apt_vid_1', doctor)
    expect(appointments[0]?.status).toBe('in_consultation')
    expect(videoSessions[0]?.admittedAt).not.toBeNull()

    // Both sides save stats without overwriting each other
    await service.recordStats('apt_vid_1', doctor, { rttMs: 42, reconnects: 0, ok: true })
    await service.recordStats('apt_vid_1', patient, { rttMs: 55, reconnects: 1, ok: true })
    expect(videoSessions[0]?.quality).toMatchObject({
      doctor: { rttMs: 42, reconnects: 0, ok: true },
      patient: { rttMs: 55, reconnects: 1, ok: true },
    })

    // Ending call records reason and emits end signal to room
    await service.endCall('apt_vid_1', doctor, { reason: 'completed' })
    expect(videoSessions[0]?.endReason).toBe('completed')
    expect(roomSignals).toEqual([{ room: docToken.room, type: 'end' }])
  })

  it('blocks joining before the 15-minute window with JOIN_WINDOW_CLOSED', async () => {
    const { db } = createFakeCallsPrisma(60)
    const service = createCallsService(db)
    const doctor = { kind: 'staff' as const, userId: 'usr_doc', clinicId: 'cln_a', canWriteVisit: true }

    await expect(service.issueCallToken('apt_vid_1', doctor)).rejects.toMatchObject({
      statusCode: 403,
      code: 'JOIN_WINDOW_CLOSED',
    })
  })
})
