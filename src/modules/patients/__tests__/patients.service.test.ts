import { describe, expect, it } from 'vitest'
import { formatPatientDto, normalizePhoneE164 } from '../patients.service.js'

describe('patients.service (BE-025)', () => {
  it('normalizes 10-digit Indian mobile numbers to E.164', () => {
    expect(normalizePhoneE164('9800000001')).toBe('+919800000001')
    expect(normalizePhoneE164('+91 98000 00001')).toBe('+919800000001')
  })

  it('masks phone and omits allergies/conditions for receptionist permissions', () => {
    const now = new Date()
    const patient = {
      id: 'pat_1',
      clinicId: 'cln_1',
      name: 'Meera Iyer',
      phone: '+919800000001',
      dob: '1988-04-12',
      ageYears: null,
      gender: 'female' as const,
      bloodGroup: 'B+',
      allergiesEnc: JSON.stringify(['Penicillin']),
      conditionsEnc: JSON.stringify(['Hypothyroidism']),
      email: null,
      abhaId: null,
      lastVisitAt: null,
      createdAt: now,
      updatedAt: now,
    }

    const limited = formatPatientDto(patient, ['patient.read.limited'])
    expect(limited.phone).toBe('+91 ••••• 0001')
    expect(limited.allergies).toEqual([])
    expect(limited.conditions).toEqual([])

    const full = formatPatientDto(patient, ['patient.read', 'patient.phone.full'])
    expect(full.phone).toBe('+919800000001')
    expect(full.allergies).toEqual(['Penicillin'])
    expect(full.conditions).toEqual(['Hypothyroidism'])
  })
})
