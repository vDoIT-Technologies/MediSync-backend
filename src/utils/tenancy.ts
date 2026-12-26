import type { Permission } from '../modules/auth/permissions.js'
import { AppError } from './error.js'

/**
 * Returns the caller's clinicId strictly from the authenticated session token.
 * Never read clinicId from request body, query, or params.
 */
export function getTenantClinicId(user: { clinicId: string | null } | undefined): string {
  if (!user || !user.clinicId) {
    throw AppError.forbidden('Clinic context required', 'FORBIDDEN')
  }
  return user.clinicId
}

/**
 * Adds `clinicId` from the authenticated token into any Prisma `where` clause.
 */
export function clinicScope<T extends Record<string, unknown>>(
  clinicId: string,
  where?: T,
): T & { clinicId: string } {
  return { ...(where ?? ({} as T)), clinicId }
}

/**
 * Ensures a fetched record exists and belongs to the caller's clinic.
 * Returns 404 (never 403) for cross-clinic IDs so existence is never leaked.
 */
export function assertTenantRecord<T extends { clinicId: string | null }>(
  record: T | null | undefined,
  clinicId: string,
  message = 'Resource not found',
): T {
  if (!record || record.clinicId !== clinicId) {
    throw AppError.notFound(message, 'NOT_FOUND')
  }
  return record
}

/**
 * Masks an E.164 or national phone number to `+91 ••••• 1234`, matching the frontend helper.
 */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '')
  if (digits.length < 4) return '••••'
  return `${phone.startsWith('+') ? '+' + digits.slice(0, 2) + ' ' : ''}••••• ${digits.slice(-4)}`
}

export interface PatientRecordLike {
  id: string
  clinicId: string
  name: string
  phone: string
  dob?: string | null
  ageYears?: number | null
  gender: string
  bloodGroup?: string | null
  allergiesEnc?: string | null
  conditionsEnc?: string | null
  email?: string | null
  abhaId?: string | null
  lastVisitAt?: Date | string | null
  createdAt?: Date | string
  updatedAt?: Date | string
}

/**
 * Redacts patient fields based on the caller's permissions:
 * - Without `patient.phone.full`, phone is masked (`+91 ••••• 1234`).
 * - Without `patient.read`, allergies and conditions are omitted (receptionist view).
 */
export function sanitizePatientForStaff<T extends PatientRecordLike>(
  patient: T,
  permissions: readonly Permission[],
): Record<string, unknown> {
  const canReadFull = permissions.includes('patient.read')
  const canReadPhone = permissions.includes('patient.phone.full')

  const base: Record<string, unknown> = {
    id: patient.id,
    clinicId: patient.clinicId,
    name: patient.name,
    phone: canReadPhone ? patient.phone : maskPhone(patient.phone),
    dob: patient.dob ?? null,
    ageYears: patient.ageYears ?? null,
    gender: patient.gender,
    bloodGroup: patient.bloodGroup ?? null,
    email: patient.email ?? null,
    abhaId: patient.abhaId ?? null,
    lastVisitAt: patient.lastVisitAt ?? null,
    createdAt: patient.createdAt,
    updatedAt: patient.updatedAt,
  }

  if (canReadFull) {
    base.allergies = patient.allergiesEnc ?? null
    base.conditions = patient.conditionsEnc ?? null
  }

  return base
}
