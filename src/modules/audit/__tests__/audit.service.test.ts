import type { PrismaClient } from '@prisma/client'
import type { Job } from 'bullmq'
import { describe, expect, it } from 'vitest'
import type { AuditJobData } from '../../../queues/index.js'
import { createAuditProcessor, createAuditService } from '../audit.service.js'

interface MemAuditRow {
  id: string
  clinicId: string | null
  userId: string | null
  actorPhone: string | null
  actorRole: string | null
  action: string
  entity: string
  entityId: string | null
  patientId: string | null
  ip: string | null
  requestId: string | null
  createdAt: Date
}

function createFakeAuditPrisma() {
  const patients = [
    { id: 'pat_a1', clinicId: 'cln_a' },
    { id: 'pat_b1', clinicId: 'cln_b' },
  ]
  const auditLogs: MemAuditRow[] = []
  let seq = 0

  const db = {
    patient: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        patients.find((p) => p.id === where.id) ?? null,
    },
    auditLog: {
      create: async ({ data }: { data: Omit<MemAuditRow, 'id' | 'createdAt'> }) => {
        const row: MemAuditRow = {
          id: `aud_${++seq}`,
          ...data,
          createdAt: new Date(Date.now() + seq),
        }
        auditLogs.push(row)
        return { ...row }
      },
      findMany: async ({
        where,
        take,
      }: {
        where: { clinicId: string; patientId: string }
        take: number
      }) =>
        auditLogs
          .filter((r) => r.clinicId === where.clinicId && r.patientId === where.patientId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, take),
    },
  }

  return { db: db as unknown as PrismaClient, auditLogs }
}

describe('Audit service & queue processor (BE-009)', () => {
  it('writes audit rows through the queue processor and returns per-patient logs', async () => {
    const { db, auditLogs } = createFakeAuditPrisma()
    const processor = createAuditProcessor(db)
    const service = createAuditService(db)

    await processor({
      data: {
        clinicId: 'cln_a',
        actorId: 'usr_doc',
        actorRole: 'doctor',
        action: 'view',
        resourceType: 'patient',
        resourceId: 'pat_a1',
        patientId: 'pat_a1',
        ip: '10.0.0.1',
        requestId: 'req_1',
      },
    } as Job<AuditJobData>)

    await processor({
      data: {
        clinicId: 'cln_a',
        actorPhone: '+919800000001',
        actorRole: 'patient',
        action: 'login',
        resourceType: 'auth',
        resourceId: 'pat_a1',
        patientId: 'pat_a1',
        ip: '10.0.0.2',
        requestId: 'req_2',
      },
    } as Job<AuditJobData>)

    expect(auditLogs).toHaveLength(2)

    const result = await service.listPatientAuditLogs({
      clinicId: 'cln_a',
      patientId: 'pat_a1',
    })
    expect(result.items).toHaveLength(2)
    expect(result.items[0]?.actorPhone).toBe('+919800000001')
    expect(result.items[1]?.userId).toBe('usr_doc')
  })

  it('returns 404 when clinic A requests audit logs for a patient in clinic B', async () => {
    const { db } = createFakeAuditPrisma()
    const service = createAuditService(db)

    await expect(
      service.listPatientAuditLogs({
        clinicId: 'cln_a',
        patientId: 'pat_b1',
      }),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    })
  })
})
