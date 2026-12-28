import { randomUUID } from 'node:crypto'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { prisma } from '../../config/db.js'
import { env } from '../../config/env.js'
import { logger } from '../../config/logger.js'
import { s3Client } from '../../config/s3.js'
import { recordAuditEvent } from '../audit/audit.service.js'
import type { StaffUserDto } from '../auth/auth.service.js'
import type { PatientAuthContext } from '../../middlewares/auth.middleware.js'
import { AppError } from '../../utils/error.js'
import { ALLOWED_FILE_MIMES, MAX_FILE_SIZE_BYTES, type PresignFileInput } from './files.schemas.js'

export interface AuditContext {
  staffUser?: StaffUserDto
  patientSession?: PatientAuthContext
  ip?: string
  requestId?: string
}

const PRESIGN_EXPIRES_SEC = 300

function hasS3Credentials(): boolean {
  return Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY)
}

export async function createPresignedUpload(
  clinicId: string,
  input: PresignFileInput,
): Promise<{ fileId: string; uploadUrl: string }> {
  const fileId = `fil_${randomUUID().replace(/-/g, '')}`
  const s3Key = `clinic/${clinicId}/${fileId}`

  await prisma.file.create({
    data: {
      id: fileId,
      clinicId,
      s3Key,
      name: input.name,
      mime: input.mime,
      size: input.size,
      status: 'pending',
    },
  })

  if (!hasS3Credentials() && env.NODE_ENV !== 'production') {
    // Local dev fallback URL when S3 credentials are not configured
    return {
      fileId,
      uploadUrl: `https://${env.S3_BUCKET}.s3.${env.AWS_REGION}.amazonaws.com/${s3Key}?mock-presign=1`,
    }
  }

  const command = new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: s3Key,
    ContentType: input.mime,
    ContentLength: input.size,
  })

  const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: PRESIGN_EXPIRES_SEC })
  return { fileId, uploadUrl }
}

/**
 * Verifies an uploaded S3 object via HeadObject (size & content-type match) and marks the File attached.
 */
export async function confirmFileAttached(
  clinicId: string,
  fileId: string,
  options: { isPublic?: boolean } = {},
) {
  const file = await prisma.file.findUnique({ where: { id: fileId } })
  if (!file || file.clinicId !== clinicId || file.status === 'deleted') {
    throw AppError.notFound('File not found')
  }

  if (hasS3Credentials()) {
    try {
      const head = await s3Client.send(
        new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: file.s3Key }),
      )
      const contentLength = head.ContentLength ?? 0
      const contentType = head.ContentType?.toLowerCase() ?? ''
      if (contentLength <= 0 || contentLength > MAX_FILE_SIZE_BYTES) {
        throw AppError.badRequest('Uploaded file size is invalid')
      }
      if (!(ALLOWED_FILE_MIMES as readonly string[]).includes(contentType)) {
        throw AppError.badRequest('Uploaded file type is invalid')
      }
    } catch (err) {
      if (err instanceof AppError) throw err
      throw AppError.badRequest('File has not been uploaded to storage yet')
    }
  }

  return prisma.file.update({
    where: { id: fileId },
    data: {
      status: 'attached',
      attachedAt: new Date(),
      ...(options.isPublic !== undefined ? { isPublic: options.isPublic } : {}),
    },
  })
}

export async function getSignedDownloadUrl(
  fileId: string,
  caller: { staffUser?: StaffUserDto; patientSession?: PatientAuthContext },
  auditCtx: AuditContext,
): Promise<{ url: string; expiresInSec: number }> {
  const file = await prisma.file.findUnique({
    where: { id: fileId },
    include: {
      attachments: {
        include: {
          patient: { select: { id: true, phone: true } },
        },
      },
    },
  })

  if (!file || file.status === 'deleted') {
    throw AppError.notFound('File not found')
  }

  let auditedPatientId: string | undefined

  if (caller.staffUser) {
    if (file.clinicId !== caller.staffUser.clinicId) {
      throw AppError.notFound('File not found')
    }
    const isAttachment = file.attachments.length > 0
    if (isAttachment && !caller.staffUser.permissions.includes('patient.read')) {
      throw AppError.forbidden('Not allowed')
    }
    auditedPatientId = file.attachments[0]?.patientId
  } else if (caller.patientSession) {
    if (file.clinicId !== caller.patientSession.clinicId) {
      throw AppError.notFound('File not found')
    }
    const matchingAttachment = file.attachments.find(
      (att) => att.patient.phone === caller.patientSession!.phone,
    )
    if (!matchingAttachment) {
      throw AppError.forbidden('Not allowed')
    }
    auditedPatientId = matchingAttachment.patientId
  } else {
    throw AppError.unauthorized('Authentication required')
  }

  let url: string
  if (!hasS3Credentials() && env.NODE_ENV !== 'production') {
    url = `https://${env.S3_BUCKET}.s3.${env.AWS_REGION}.amazonaws.com/${file.s3Key}?mock-download=1`
  } else {
    const command = new GetObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: file.s3Key,
      ResponseContentDisposition: `inline; filename="${encodeURIComponent(file.name)}"`,
    })
    url = await getSignedUrl(s3Client, command, { expiresIn: PRESIGN_EXPIRES_SEC })
  }

  recordAuditEvent({
    clinicId: file.clinicId,
    actorId: auditCtx.staffUser?.id,
    actorPhone: auditCtx.patientSession?.phone,
    actorRole: auditCtx.staffUser?.role ?? (auditCtx.patientSession ? 'patient' : undefined),
    action: 'view',
    resourceType: 'file',
    resourceId: file.id,
    patientId: auditedPatientId,
    ip: auditCtx.ip,
    requestId: auditCtx.requestId,
  })

  return { url, expiresInSec: PRESIGN_EXPIRES_SEC }
}

/**
 * Resolves a public file (strictly clinic logos or doctor signatures).
 * Every other file returns 404.
 */
export async function getPublicFileStream(fileId: string): Promise<{
  mime: string
  name: string
  body: NodeJS.ReadableStream | null
}> {
  const file = await prisma.file.findUnique({ where: { id: fileId } })
  if (!file || file.status === 'deleted') {
    throw AppError.notFound('File not found')
  }

  const [clinicLogo, doctorSignature] = await Promise.all([
    prisma.clinic.findFirst({ where: { logoFileId: fileId }, select: { id: true } }),
    prisma.doctor.findFirst({ where: { signatureFileId: fileId }, select: { id: true } }),
  ])

  if (!clinicLogo && !doctorSignature && !file.isPublic) {
    throw AppError.notFound('File not found')
  }

  if (!hasS3Credentials() && env.NODE_ENV !== 'production') {
    return { mime: file.mime, name: file.name, body: null }
  }

  const response = await s3Client.send(
    new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: file.s3Key }),
  )
  return {
    mime: file.mime,
    name: file.name,
    body: (response.Body as NodeJS.ReadableStream | undefined) ?? null,
  }
}

/**
 * Deletes pending files that were never attached within 24 hours (BE-057 cron).
 */
export async function cleanupOrphanPendingFiles(olderThanHours = 24): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanHours * 3600_000)
  const orphans = await prisma.file.findMany({
    where: {
      status: 'pending',
      createdAt: { lt: cutoff },
    },
    take: 200,
  })

  let deleted = 0
  for (const file of orphans) {
    if (hasS3Credentials()) {
      try {
        await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: file.s3Key }))
      } catch (err) {
        logger.warn({ err, fileId: file.id }, 'Failed to delete orphan S3 object')
      }
    }
    await prisma.file.update({
      where: { id: file.id },
      data: { status: 'deleted' },
    })
    deleted++
  }

  return deleted
}
