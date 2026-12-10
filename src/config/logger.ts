import pino from 'pino'
import { env } from './env.js'

/**
 * Pino logger configured with PHI/PII redaction paths per BE-005 / BE-001.
 * Never logs patient names, phones, emails, diagnoses, clinical notes, or OTPs.
 */
export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.body.password',
      'req.body.otp',
      'req.body.code',
      'req.body.name',
      'req.body.phone',
      'req.body.email',
      'req.body.diagnosis',
      'req.body.notes',
      'req.body.complaints',
      'req.body.examination',
      'req.body.allergies',
      'req.body.conditions',
      '*.password',
      '*.otp',
      '*.diagnosis',
      '*.notes',
      '*.phone',
    ],
    censor: '[REDACTED]',
  },
  ...(env.NODE_ENV === 'development'
    ? {
        transport: {
          target: 'pino/file',
          options: { destination: 1 },
        },
      }
    : {}),
})
