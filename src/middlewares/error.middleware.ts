import type { NextFunction, Request, Response } from 'express'
import { ZodError } from 'zod'
import { logger } from '../config/logger.js'
import { captureException } from '../config/sentry.js'
import { AppError } from '../utils/error.js'

/**
 * Central Express error handler.
 * Every error follows the contract: { code, message, requestId, fields? }
 */
export function errorMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const requestId = req.requestId ?? 'unknown'

  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error({ err, requestId, path: req.path, method: req.method }, 'Server AppError')
      captureException(err, { requestId, path: req.path, method: req.method })
    }
    res.status(err.statusCode).json({
      code: err.code,
      message: err.message,
      requestId,
      ...(err.fields ? { fields: err.fields } : {}),
    })
    return
  }

  if (err instanceof ZodError) {
    const fields: Record<string, string> = {}
    for (const issue of err.issues) {
      const key = issue.path.join('.') || 'body'
      if (!fields[key]) {
        fields[key] = issue.message
      }
    }
    res.status(400).json({
      code: 'VALIDATION',
      message: 'Validation failed',
      requestId,
      fields,
    })
    return
  }

  logger.error({ err, requestId, path: req.path, method: req.method }, 'Unhandled error')
  captureException(err, { requestId, path: req.path, method: req.method })

  res.status(500).json({
    code: 'INTERNAL_ERROR',
    message: 'An unexpected error occurred',
    requestId,
  })
}
