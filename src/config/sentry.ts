import * as Sentry from '@sentry/node'
import type { ErrorEvent, EventHint } from '@sentry/node'
import { env } from './env.js'
import { logger } from './logger.js'

const SENSITIVE_KEY_PATTERN =
  /^(authorization|cookie|set-cookie|x-api-key|password|otp|code|totpcode|totpsecret|secret|token|accesstoken|refreshtoken|name|patientname|doctorname|fullname|phone|mobile|email|diagnosis|notes|complaints|examination|allergies|conditions|prescription|medicines|dob|dateofbirth|address|body|requestbody|reqbody|message|reply|conversationid|llm_api_key)$/i

const SENSITIVE_QUERY_PARAM_PATTERN =
  /^(name|patientName|doctorName|phone|mobile|email|otp|code|token|diagnosis|notes|q|search)$/i

function scrubRecord(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubRecord(item, depth + 1))
  }
  if (typeof value !== 'object') {
    return value
  }
  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = '[REDACTED]'
    } else {
      result[key] = scrubRecord(entry, depth + 1)
    }
  }
  return result
}

function scrubQueryString(queryString: string): string {
  const params = new URLSearchParams(queryString)
  for (const key of Array.from(params.keys())) {
    if (SENSITIVE_QUERY_PARAM_PATTERN.test(key)) {
      params.set(key, '[REDACTED]')
    }
  }
  return params.toString()
}

/**
 * Sentry beforeSend hook (BE-005).
 * Strips request bodies, cookies, auth headers, user PII, and PHI fields
 * so thrown errors never send patient data to Sentry.
 */
export function scrubSentryEvent(event: ErrorEvent, _hint?: EventHint): ErrorEvent {
  if (event.request) {
    delete event.request.data
    delete event.request.cookies

    if (event.request.headers) {
      const sanitizedHeaders: Record<string, string> = {}
      for (const [key, val] of Object.entries(event.request.headers)) {
        sanitizedHeaders[key] = SENSITIVE_KEY_PATTERN.test(key) ? '[REDACTED]' : val
      }
      event.request.headers = sanitizedHeaders
    }

    if (typeof event.request.query_string === 'string') {
      event.request.query_string = scrubQueryString(event.request.query_string)
    } else if (event.request.query_string && typeof event.request.query_string === 'object') {
      event.request.query_string = scrubRecord(event.request.query_string) as Record<string, string>
    }
  }

  if (event.user) {
    const safeUser: Sentry.User = {}
    if (event.user.id !== undefined) safeUser.id = event.user.id
    event.user = safeUser
  }

  if (event.extra) {
    event.extra = scrubRecord(event.extra) as Record<string, unknown>
  }

  if (event.contexts) {
    event.contexts = scrubRecord(event.contexts) as ErrorEvent['contexts']
  }

  if (event.tags) {
    event.tags = scrubRecord(event.tags) as Record<string, string>
  }

  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((crumb) => {
      if (!crumb.data) return crumb
      const cleaned = { ...crumb.data }
      delete cleaned.body
      delete cleaned.requestBody
      return {
        ...crumb,
        data: scrubRecord(cleaned) as Record<string, unknown>,
      }
    })
  }

  return event
}

export function initSentry(service = 'medisync-api'): boolean {
  if (!env.SENTRY_DSN) {
    logger.debug({ service }, 'Sentry DSN not configured; error reporting disabled')
    return false
  }

  if (Sentry.isInitialized()) {
    return true
  }

  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    beforeSend: scrubSentryEvent,
    initialScope: {
      tags: { service },
    },
  })

  logger.info({ service, environment: env.NODE_ENV }, 'Sentry initialized')
  return true
}

export interface ErrorCaptureContext {
  requestId?: string
  method?: string
  path?: string
  queue?: string
  jobId?: string
}

export function captureException(err: unknown, context?: ErrorCaptureContext): void {
  if (!Sentry.isInitialized()) {
    return
  }

  Sentry.withScope((scope) => {
    if (context?.requestId) scope.setTag('requestId', context.requestId)
    if (context?.method) scope.setTag('method', context.method)
    if (context?.path) scope.setTag('path', context.path)
    if (context?.queue) scope.setTag('queue', context.queue)
    if (context?.jobId) scope.setTag('jobId', context.jobId)
    Sentry.captureException(err)
  })
}
