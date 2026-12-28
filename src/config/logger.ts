import pino, { type DestinationStream, type LoggerOptions } from 'pino'
import { env } from './env.js'

const SENSITIVE_FIELDS = [
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'password',
  'otp',
  'code',
  'totpCode',
  'totpSecret',
  'secret',
  'token',
  'accessToken',
  'refreshToken',
  'name',
  'patientName',
  'doctorName',
  'fullName',
  'phone',
  'mobile',
  'email',
  'diagnosis',
  'notes',
  'complaints',
  'examination',
  'allergies',
  'conditions',
  'prescription',
  'medicines',
  'dob',
  'dateOfBirth',
  'address',
  'message',
  'reply',
  'conversationId',
  'LLM_API_KEY',
] as const

export const LOGGER_REDACT_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  ...SENSITIVE_FIELDS.flatMap((field) => [
    field,
    `*.${field}`,
    `*.*.${field}`,
    `req.body.${field}`,
    `req.body.*.${field}`,
    `req.query.${field}`,
  ]),
]

export const loggerOptions: LoggerOptions = {
  level: env.LOG_LEVEL,
  redact: {
    paths: LOGGER_REDACT_PATHS,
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
}

/**
 * Pino logger configured with PHI/PII redaction paths per BE-005.
 * Never logs patient names, phones, emails, diagnoses, clinical notes, or OTPs.
 */
export function createLogger(destination?: DestinationStream) {
  if (destination) {
    return pino(
      {
        level: env.LOG_LEVEL,
        redact: loggerOptions.redact,
      },
      destination,
    )
  }
  return pino(loggerOptions)
}

export const logger = createLogger()
