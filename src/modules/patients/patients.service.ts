import type { Patient } from '@prisma/client'
import { prisma } from '../../config/db.js'
import { recordAuditEvent } from '../audit/audit.service.js'
import type { AuditContext } from '../files/files.service.js'
import type { Permission } from '../auth/permissions.js'
import { AppError } from '../../utils/error.js'
import { maskPhone } from '../../utils/tenancy.js'
import type {
  CreatePatientInput,
  MergePatientsInput,
  SearchPatientsInput,
} from './patients.schemas.js'

export function normalizePhoneE164(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `+91${digits}`
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return `+${digits}`
  }
  if (raw.startsWith('+') && digits.length >= 10) {
    return `+${digits}`
  }
  throw AppError.badRequest('Invalid Indian mobile number', {
    phone: 'Enter a valid 10-digit mobile number',
  })
}

function parseEncryptedStringList(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

export function formatPatientDto(patient: Patient, permissions: readonly Permission[]) {
  const canReadFull = permissions.includes('patient.read')
  const canReadPhone = permissions.includes('patient.phone.full')

  return {
    id: patient.id,
    clinicId: patient.clinicId,
    name: patient.name,
    phone: canReadPhone ? patient.phone : maskPhone(patient.phone),
    dob: patient.dob ?? null,
    ageYears: patient.ageYears ?? null,
    gender: patient.gender,
    bloodGroup: patient.bloodGroup ?? null,
    allergies: canReadFull ? parseEncryptedStringList(patient.allergiesEnc) : [],
    conditions: canReadFull ? parseEncryptedStringList(patient.conditionsEnc) : [],
    email: patient.email ?? null,
    createdAt: patient.createdAt.toISOString(),
    lastVisitAt: patient.lastVisitAt ? patient.lastVisitAt.toISOString() : null,
  }
}

export async function searchPatients(
  clinicId: string,
  input: SearchPatientsInput,
  permissions: readonly Permission[],
) {
  const q = input.q.trim()
  const page = input.page
  const pageSize = input.pageSize
  const skip = (page - 1) * pageSize

  const digitsOnly = q.replace(/\D/g, '')

  const where =
    q.length === 0
      ? { clinicId }
      : {
          clinicId,
          OR: [
            { name: { contains: q, mode: 'insensitive' as const } },
            ...(digitsOnly.length >= 3
              ? [{ phone: { contains: digitsOnly } }]
              : [{ phone: { contains: q } }]),
          ],
        }

  const [items, total] = await Promise.all([
    prisma.patient.findMany({
      where,
      orderBy: [{ lastVisitAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      skip,
      take: pageSize,
    }),
    prisma.patient.count({ where }),
  ])

  return {
    items: items.map((p) => formatPatientDto(p, permissions)),
    total,
    page,
    pageSize,
  }
}

export async function matchPatientsByPhone(
  clinicId: string,
  rawPhone: string,
  permissions: readonly Permission[],
) {
  const digits = rawPhone.replace(/\D/g, '').slice(-10)
  if (digits.length < 4) {
    return []
  }

  const matches = await prisma.patient.findMany({
    where: {
      clinicId,
      phone: { endsWith: digits },
    },
    orderBy: [{ lastVisitAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }],
  })

  return matches.map((p) => formatPatientDto(p, permissions))
}

export async function createPatient(
  clinicId: string,
  input: CreatePatientInput,
  permissions: readonly Permission[],
  auditCtx: AuditContext,
) {
  const phone = normalizePhoneE164(input.phone)
  const nameTrimmed = input.name.trim()

  if (!input.force) {
    const existing = await prisma.patient.findFirst({
      where: {
        clinicId,
        phone,
        name: { equals: nameTrimmed, mode: 'insensitive' },
      },
    })
    if (existing) {
      throw AppError.conflict(
        'A patient with this phone number and name already exists',
        'DUPLICATE_PATIENT',
      )
    }
  }

  const patient = await prisma.patient.create({
    data: {
      clinicId,
      name: nameTrimmed,
      phone,
      gender: input.gender,
      dob: input.dob ?? null,
      ageYears: input.ageYears ?? null,
      bloodGroup: input.bloodGroup ?? null,
      email: input.email ? input.email : null,
      allergiesEnc: JSON.stringify(input.allergies ?? []),
      conditionsEnc: JSON.stringify(input.conditions ?? []),
    },
  })

  recordAuditEvent({
    clinicId,
    actorId: auditCtx.staffUser?.id,
    actorRole: auditCtx.staffUser?.role,
    action: 'create',
    resourceType: 'patient',
    resourceId: patient.id,
    patientId: patient.id,
    ip: auditCtx.ip,
    requestId: auditCtx.requestId,
  })

  return formatPatientDto(patient, permissions)
}

export async function mergePatients(
  clinicId: string,
  input: MergePatientsInput,
  permissions: readonly Permission[],
  auditCtx: AuditContext,
) {
  if (input.primaryPatientId === input.duplicatePatientId) {
    throw AppError.badRequest('Cannot merge a patient into themselves')
  }

  const [primary, duplicate] = await Promise.all([
    prisma.patient.findUnique({ where: { id: input.primaryPatientId } }),
    prisma.patient.findUnique({ where: { id: input.duplicatePatientId } }),
  ])

  if (!primary || primary.clinicId !== clinicId || !duplicate || duplicate.clinicId !== clinicId) {
    throw AppError.notFound('Patient not found')
  }

  const merged = await prisma.$transaction(async (tx) => {
    await tx.appointment.updateMany({
      where: { clinicId, patientId: duplicate.id },
      data: { patientId: primary.id },
    })
    await tx.visit.updateMany({
      where: { clinicId, patientId: duplicate.id },
      data: { patientId: primary.id },
    })
    await tx.prescription.updateMany({
      where: { clinicId, patientId: duplicate.id },
      data: { patientId: primary.id },
    })
    await tx.attachment.updateMany({
      where: { clinicId, patientId: duplicate.id },
      data: { patientId: primary.id },
    })
    await tx.payment.updateMany({
      where: { clinicId, patientId: duplicate.id },
      data: { patientId: primary.id },
    })
    await tx.notification.updateMany({
      where: { clinicId, patientId: duplicate.id },
      data: { patientId: primary.id },
    })
    await tx.consent.updateMany({
      where: { patientId: duplicate.id },
      data: { patientId: primary.id },
    })
    await tx.dataRequest.updateMany({
      where: { clinicId, patientId: duplicate.id },
      data: { patientId: primary.id },
    })

    const combinedAllergies = Array.from(
      new Set([
        ...parseEncryptedStringList(primary.allergiesEnc),
        ...parseEncryptedStringList(duplicate.allergiesEnc),
      ]),
    )
    const combinedConditions = Array.from(
      new Set([
        ...parseEncryptedStringList(primary.conditionsEnc),
        ...parseEncryptedStringList(duplicate.conditionsEnc),
      ]),
    )

    const updated = await tx.patient.update({
      where: { id: primary.id },
      data: {
        allergiesEnc: JSON.stringify(combinedAllergies),
        conditionsEnc: JSON.stringify(combinedConditions),
        lastVisitAt:
          primary.lastVisitAt && duplicate.lastVisitAt
            ? primary.lastVisitAt > duplicate.lastVisitAt
              ? primary.lastVisitAt
              : duplicate.lastVisitAt
            : primary.lastVisitAt ?? duplicate.lastVisitAt,
      },
    })

    await tx.patient.delete({ where: { id: duplicate.id } })
    return updated
  })

  recordAuditEvent({
    clinicId,
    actorId: auditCtx.staffUser?.id,
    actorRole: auditCtx.staffUser?.role,
    action: 'merge',
    resourceType: 'patient',
    resourceId: primary.id,
    patientId: primary.id,
    ip: auditCtx.ip,
    requestId: auditCtx.requestId,
  })

  return formatPatientDto(merged, permissions)
}
