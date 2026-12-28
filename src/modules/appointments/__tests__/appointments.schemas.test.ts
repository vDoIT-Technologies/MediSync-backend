import { describe, expect, it } from 'vitest'
import { patchAppointmentSchema, walkInSchema } from '../appointments.schemas.js'

describe('appointments.schemas (BE-016 / BE-017)', () => {
  it('requires start datetime when action is reschedule', () => {
    expect(patchAppointmentSchema.safeParse({ action: 'reschedule' }).success).toBe(false)
    expect(
      patchAppointmentSchema.safeParse({
        action: 'reschedule',
        start: '2026-12-27T10:00:00.000Z',
      }).success,
    ).toBe(true)
  })

  it('requires either patientId or newPatient for walk-in', () => {
    expect(walkInSchema.safeParse({ doctorId: 'doc_rao' }).success).toBe(false)
    expect(
      walkInSchema.safeParse({ doctorId: 'doc_rao', patientId: 'pat_1' }).success,
    ).toBe(true)
  })
})
