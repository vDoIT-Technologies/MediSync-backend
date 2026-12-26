import type { Request, Response } from 'express'
import { describe, expect, it, vi } from 'vitest'
import { requireClinicScope, requirePermission } from '../../../middlewares/auth.middleware.js'
import {
  assertTenantRecord,
  clinicScope,
  getTenantClinicId,
  maskPhone,
  sanitizePatientForStaff,
} from '../../../utils/tenancy.js'
import { getPermissionsForRole, type Permission } from '../permissions.js'

const EXPECTED_PERMISSIONS: Permission[] = [
  'clinic.manage',
  'staff.manage',
  'schedule.manage',
  'appointment.manage',
  'queue.manage',
  'patient.read',
  'patient.read.limited',
  'patient.write',
  'patient.phone.full',
  'visit.write',
  'prescription.write',
  'payment.read',
  'payment.refund',
  'reports.read',
  'billing.manage',
  'platform.admin',
  'dev.inbox',
]

describe('Roles, permissions & clinic isolation (BE-008)', () => {
  it('defines all 17 frontend permission strings and restricts receptionist', () => {
    const allAssigned = new Set<Permission>([
      ...getPermissionsForRole('admin'),
      ...getPermissionsForRole('doctor'),
      ...getPermissionsForRole('receptionist'),
      ...getPermissionsForRole('superadmin'),
    ])

    for (const perm of EXPECTED_PERMISSIONS) {
      expect(allAssigned.has(perm)).toBe(true)
    }
    expect(allAssigned.size).toBe(17)

    const receptionistPerms = getPermissionsForRole('receptionist')
    expect(receptionistPerms).toContain('patient.read.limited')
    expect(receptionistPerms).not.toContain('patient.read')
    expect(receptionistPerms).not.toContain('patient.phone.full')
    expect(receptionistPerms).not.toContain('visit.write')
    expect(receptionistPerms).not.toContain('prescription.write')
  })

  it('masks phone and hides allergies/conditions for receptionists', () => {
    const patient = {
      id: 'pat_1',
      clinicId: 'cln_a',
      name: 'Meera Iyer',
      phone: '+919800001234',
      gender: 'female',
      allergiesEnc: 'Penicillin',
      conditionsEnc: 'Hypothyroidism',
    }

    expect(maskPhone('+919800001234')).toBe('+91 ••••• 1234')

    const receptionView = sanitizePatientForStaff(patient, getPermissionsForRole('receptionist'))
    expect(receptionView.phone).toBe('+91 ••••• 1234')
    expect(receptionView).not.toHaveProperty('allergies')
    expect(receptionView).not.toHaveProperty('conditions')

    const doctorView = sanitizePatientForStaff(patient, getPermissionsForRole('doctor'))
    expect(doctorView.phone).toBe('+919800001234')
    expect(doctorView.allergies).toBe('Penicillin')
    expect(doctorView.conditions).toBe('Hypothyroidism')
  })

  it('ensures clinic A can never read clinic B and returns 404 (not 403)', () => {
    const clinicARecord = { id: 'pat_a', clinicId: 'cln_a' }
    const clinicBRecord = { id: 'pat_b', clinicId: 'cln_b' }

    expect(clinicScope('cln_a', { id: 'pat_b' })).toEqual({ id: 'pat_b', clinicId: 'cln_a' })
    expect(assertTenantRecord(clinicARecord, 'cln_a')).toEqual(clinicARecord)

    expect(() => assertTenantRecord(clinicBRecord, 'cln_a')).toThrowError(
      expect.objectContaining({ statusCode: 404, code: 'NOT_FOUND' }),
    )
    expect(() => assertTenantRecord(null, 'cln_a')).toThrowError(
      expect.objectContaining({ statusCode: 404, code: 'NOT_FOUND' }),
    )
    expect(() => getTenantClinicId({ clinicId: null })).toThrowError(
      expect.objectContaining({ statusCode: 403, code: 'FORBIDDEN' }),
    )
  })

  it('enforces requirePermission and requireClinicScope middleware', () => {
    const next = vi.fn()
    const res = {} as Response

    const receptionReq = {
      staffUser: {
        id: 'usr_rec',
        clinicId: 'cln_a',
        name: 'Rahul',
        email: 'r@a.example',
        role: 'receptionist',
        doctorId: null,
        twoFactorEnabled: false,
        status: 'active',
        permissions: getPermissionsForRole('receptionist'),
      },
    } as unknown as Request

    requireClinicScope(receptionReq, res, next)
    expect(receptionReq.clinicId).toBe('cln_a')

    expect(() => requirePermission('visit.write')(receptionReq, res, next)).toThrowError(
      expect.objectContaining({ statusCode: 403, code: 'FORBIDDEN' }),
    )
    expect(() => requirePermission('queue.manage')(receptionReq, res, next)).not.toThrow()
  })
})
