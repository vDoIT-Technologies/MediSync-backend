import type { Request, Response } from 'express'
import { describe, expect, it, vi } from 'vitest'

const captureExceptionMock = vi.fn()

vi.mock('../../config/sentry.js', () => ({
  captureException: captureExceptionMock,
}))

const { errorMiddleware } = await import('../error.middleware.js')

describe('errorMiddleware (Sentry integration)', () => {
  it('captures unhandled errors to Sentry with request metadata only', () => {
    captureExceptionMock.mockClear()

    const statusMock = vi.fn().mockReturnThis()
    const jsonMock = vi.fn()

    const req = {
      requestId: 'req_abc',
      path: '/api/visits',
      method: 'POST',
      body: {
        name: 'Meera Iyer',
        phone: '+919800000001',
        diagnosis: 'Fever',
      },
    } as unknown as Request

    const res = {
      status: statusMock,
      json: jsonMock,
    } as unknown as Response

    const thrown = new Error('Unexpected database failure')
    errorMiddleware(thrown, req, res, vi.fn())

    expect(statusMock).toHaveBeenCalledWith(500)
    expect(jsonMock).toHaveBeenCalledWith({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      requestId: 'req_abc',
    })
    expect(captureExceptionMock).toHaveBeenCalledTimes(1)
    expect(captureExceptionMock).toHaveBeenCalledWith(thrown, {
      requestId: 'req_abc',
      path: '/api/visits',
      method: 'POST',
    })
  })
})
