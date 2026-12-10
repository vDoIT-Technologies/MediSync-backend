export class AppError extends Error {
  public readonly statusCode: number
  public readonly code: string
  public readonly fields?: Record<string, string>

  constructor(
    statusCode: number,
    code: string,
    message: string,
    fields?: Record<string, string>,
  ) {
    super(message)
    this.name = 'AppError'
    this.statusCode = statusCode
    this.code = code
    this.fields = fields
    Error.captureStackTrace(this, this.constructor)
  }

  static badRequest(message: string, fields?: Record<string, string>, code = 'VALIDATION') {
    return new AppError(400, code, message, fields)
  }

  static unauthorized(message = 'Authentication required', code = 'UNAUTHORIZED') {
    return new AppError(401, code, message)
  }

  static forbidden(message = 'Access denied', code = 'FORBIDDEN') {
    return new AppError(403, code, message)
  }

  static notFound(message = 'Resource not found', code = 'NOT_FOUND') {
    return new AppError(404, code, message)
  }

  static conflict(message: string, code = 'CONFLICT') {
    return new AppError(409, code, message)
  }

  static gone(message: string, code = 'HOLD_EXPIRED') {
    return new AppError(410, code, message)
  }

  static unprocessable(message: string, fields?: Record<string, string>, code = 'VALIDATION') {
    return new AppError(422, code, message, fields)
  }

  static tooManyRequests(message = 'Too many attempts', code = 'TOO_MANY_ATTEMPTS') {
    return new AppError(429, code, message)
  }

  static planLimit(message = 'Plan limit reached', code = 'PLAN_LIMIT') {
    return new AppError(402, code, message)
  }
}
