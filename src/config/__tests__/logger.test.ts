import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createLogger } from '../logger.js'

describe('logger (Pino PHI/PII redaction)', () => {
  it('redacts name, phone, email, diagnosis, notes, and OTP at top level and nested', () => {
    const lines: string[] = []
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString())
        callback()
      },
    })

    const log = createLogger(stream)

    log.info(
      {
        name: 'Meera Iyer',
        phone: '+919800000001',
        email: 'meera@example.com',
        diagnosis: 'Acute bronchitis',
        notes: 'Prescribed rest and hydration',
        otp: '482910',
        patient: {
          name: 'Aarav Iyer',
          phone: '+919800000002',
          email: 'aarav@example.com',
        },
        req: {
          headers: {
            authorization: 'Bearer secret-jwt',
            cookie: 'refresh=abc',
          },
          body: {
            name: 'Priya Sharma',
            phone: '+919800000003',
            diagnosis: 'Migraine',
            notes: 'Sensitive note',
            otp: '112233',
          },
        },
        clinicId: 'clinic_123',
      },
      'Consultation updated',
    )

    const parsed = JSON.parse(lines.join('')) as Record<string, unknown>

    expect(parsed.clinicId).toBe('clinic_123')
    expect(parsed.name).toBe('[REDACTED]')
    expect(parsed.phone).toBe('[REDACTED]')
    expect(parsed.email).toBe('[REDACTED]')
    expect(parsed.diagnosis).toBe('[REDACTED]')
    expect(parsed.notes).toBe('[REDACTED]')
    expect(parsed.otp).toBe('[REDACTED]')

    const patient = parsed.patient as Record<string, unknown>
    expect(patient.name).toBe('[REDACTED]')
    expect(patient.phone).toBe('[REDACTED]')
    expect(patient.email).toBe('[REDACTED]')

    const req = parsed.req as { headers: Record<string, unknown>; body: Record<string, unknown> }
    expect(req.headers.authorization).toBe('[REDACTED]')
    expect(req.headers.cookie).toBe('[REDACTED]')
    expect(req.body.name).toBe('[REDACTED]')
    expect(req.body.phone).toBe('[REDACTED]')
    expect(req.body.diagnosis).toBe('[REDACTED]')
    expect(req.body.notes).toBe('[REDACTED]')
    expect(req.body.otp).toBe('[REDACTED]')
  })
})
