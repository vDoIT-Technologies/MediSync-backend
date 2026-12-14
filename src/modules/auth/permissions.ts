import type { Role } from '@prisma/client'

export type Permission =
  | 'clinic.manage'
  | 'staff.manage'
  | 'schedule.manage'
  | 'appointment.manage'
  | 'queue.manage'
  | 'patient.read'
  | 'patient.read.limited'
  | 'patient.write'
  | 'patient.phone.full'
  | 'visit.write'
  | 'prescription.write'
  | 'payment.read'
  | 'payment.refund'
  | 'reports.read'
  | 'billing.manage'
  | 'platform.admin'
  | 'dev.inbox'

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: [
    'clinic.manage',
    'staff.manage',
    'schedule.manage',
    'appointment.manage',
    'queue.manage',
    'patient.read',
    'patient.write',
    'patient.phone.full',
    'payment.read',
    'payment.refund',
    'reports.read',
    'billing.manage',
    'dev.inbox',
  ],
  doctor: [
    'schedule.manage',
    'appointment.manage',
    'queue.manage',
    'patient.read',
    'patient.write',
    'patient.phone.full',
    'visit.write',
    'prescription.write',
    'payment.read',
  ],
  receptionist: [
    'appointment.manage',
    'queue.manage',
    'patient.read.limited',
    'patient.write',
    'payment.read',
  ],
  superadmin: ['platform.admin', 'dev.inbox'],
}

export function getPermissionsForRole(role: Role): Permission[] {
  return [...ROLE_PERMISSIONS[role]]
}
