import type { PrismaClient } from '@prisma/client'
import type { Job } from 'bullmq'
import { prisma as defaultPrisma } from '../../config/db.js'
import { logger } from '../../config/logger.js'
import { enqueueAudit, type AuditJobData } from '../../queues/index.js'
import { AppError } from '../../utils/error.js'
import { assertTenantRecord, clinicScope } from '../../utils/tenancy.js'

export interface AuditLogDto {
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

export interface ListPatientAuditLogsInput {
  clinicId: string
  patientId: string
  limit?: number
  cursor?: string
}

/**
 * Enqueues an audit log entry onto the BullMQ `audit` queue without blocking or failing the request.
 */
export function recordAuditEvent(data: AuditJobData): void {
  enqueueAudit(data).catch((err: unknown) => {
    logger.warn({ err, action: data.action, entity: data.resourceType }, 'Failed to enqueue audit log')
  })
}

export function createAuditService(db: PrismaClient = defaultPrisma as unknown as PrismaClient) {
  /** Persists a single append-only audit row (called by the BullMQ audit queue worker). */
  async function writeAuditRow(data: AuditJobData): Promise<AuditLogDto> {
    return db.auditLog.create({
      data: {
        clinicId: data.clinicId ?? null,
        userId: data.actorId ?? null,
        actorPhone: data.actorPhone ?? null,
        actorRole: data.actorRole ?? null,
        action: data.action,
        entity: data.resourceType,
        entityId: data.resourceId ?? null,
        patientId: data.patientId ?? null,
        ip: data.ip ?? null,
        requestId: data.requestId ?? null,
      },
    })
  }

  /**
   * Lists append-only audit log entries for a patient within the caller's clinic.
   * Returns 404 (not 403) if the patient does not exist or belongs to another clinic.
   */
  async function listPatientAuditLogs(input: ListPatientAuditLogsInput): Promise<{
    items: AuditLogDto[]
    nextCursor: string | null
  }> {
    const patient = await db.patient.findUnique({
      where: { id: input.patientId },
      select: { id: true, clinicId: true },
    })
    assertTenantRecord(patient, input.clinicId, 'Patient not found')

    const take = Math.min(Math.max(input.limit ?? 50, 1), 100)
    const rows = await db.auditLog.findMany({
      where: clinicScope(input.clinicId, { patientId: input.patientId }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    })

    const hasMore = rows.length > take
    const items = hasMore ? rows.slice(0, take) : rows
    const nextCursor = hasMore ? (items[items.length - 1]?.id ?? null) : null

    return { items, nextCursor }
  }

  /** Convenience helper for route handlers auditing patient record access (view/create/update/export). */
  function auditPatientAccess(params: {
    clinicId: string
    patientId: string
    action: 'view' | 'create' | 'update' | 'export'
    entity: 'patient' | 'visit' | 'prescription' | 'attachment' | 'file' | 'payment'
    entityId?: string
    actorId?: string
    actorPhone?: string
    actorRole?: string
    ip?: string
    requestId?: string
  }): void {
    recordAuditEvent({
      clinicId: params.clinicId,
      patientId: params.patientId,
      action: params.action,
      resourceType: params.entity,
      resourceId: params.entityId ?? params.patientId,
      actorId: params.actorId,
      actorPhone: params.actorPhone,
      actorRole: params.actorRole,
      ip: params.ip,
      requestId: params.requestId,
    })
  }

  return {
    writeAuditRow,
    listPatientAuditLogs,
    auditPatientAccess,
  }
}

export function createAuditProcessor(db?: PrismaClient) {
  const service = createAuditService(db)
  return async (job: Job<AuditJobData>) => {
    if (!job.data || !job.data.action || !job.data.resourceType) {
      throw AppError.badRequest('Invalid audit job payload')
    }
    await service.writeAuditRow(job.data)
  }
}

export const auditService = createAuditService()
