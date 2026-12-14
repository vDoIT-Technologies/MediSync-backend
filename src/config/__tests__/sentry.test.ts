import type { ErrorEvent } from '@sentry/node'
import { describe, expect, it } from 'vitest'
import { scrubSentryEvent } from '../sentry.js'

describe('sentry beforeSend (scrubSentryEvent)', () => {
  it('strips request bodies, cookies, auth headers, user PII, and PHI fields', () => {
    const rawEvent: ErrorEvent = {
      type: undefined,
      event_id: 'evt_123',
      request: {
        method: 'POST',
        url: 'https://api.medisync.test/api/visits/123',
        query_string: 'name=Meera&page=2&phone=9800000001',
        data: {
          name: 'Meera Iyer',
          phone: '+919800000001',
          diagnosis: 'Type 2 Diabetes',
          notes: 'Private clinical notes',
          otp: '654321',
        },
        cookies: {
          refresh_token: 'secret-cookie',
        },
        headers: {
          authorization: 'Bearer top-secret-token',
          cookie: 'refresh_token=secret-cookie',
          'x-request-id': 'req-456',
        },
      },
      user: {
        id: 'usr_123',
        email: 'doctor@clinic.test',
        username: 'dr.sharma',
        ip_address: '203.0.113.10',
      },
      extra: {
        patientName: 'Meera Iyer',
        diagnosis: 'Hypertension',
        clinicId: 'clinic_1',
      },
      breadcrumbs: [
        {
          category: 'http',
          data: {
            url: '/api/patients/search',
            body: { name: 'Meera' },
            phone: '+919800000001',
            statusCode: 500,
          },
        },
      ],
    }

    const scrubbed = scrubSentryEvent(rawEvent)

    expect(scrubbed.request?.data).toBeUndefined()
    expect(scrubbed.request?.cookies).toBeUndefined()
    expect(scrubbed.request?.headers?.authorization).toBe('[REDACTED]')
    expect(scrubbed.request?.headers?.cookie).toBe('[REDACTED]')
    expect(scrubbed.request?.headers?.['x-request-id']).toBe('req-456')
    expect(scrubbed.request?.query_string).toBe('name=%5BREDACTED%5D&page=2&phone=%5BREDACTED%5D')

    expect(scrubbed.user).toEqual({ id: 'usr_123' })

    expect(scrubbed.extra).toEqual({
      patientName: '[REDACTED]',
      diagnosis: '[REDACTED]',
      clinicId: 'clinic_1',
    })

    const crumbData = scrubbed.breadcrumbs?.[0]?.data as Record<string, unknown>
    expect(crumbData.body).toBeUndefined()
    expect(crumbData.phone).toBe('[REDACTED]')
    expect(crumbData.statusCode).toBe(500)
  })
})
