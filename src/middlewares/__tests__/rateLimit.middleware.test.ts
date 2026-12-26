import type { Request, Response } from 'express'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearMemoryRateLimits, createRateLimiter, hashRateLimitKey } from '../rateLimit.middleware.js'

function mockReq(ip: string, body: Record<string, unknown> = {}): Request {
  return { ip, body } as unknown as Request
}

function mockRes() {
  const headers: Record<string, string> = {}
  return {
    headers,
    res: {
      setHeader: (name: string, value: string) => {
        headers[name.toLowerCase()] = value
      },
    } as unknown as Response,
  }
}

describe('Rate limit middleware (BE-058)', () => {
  beforeEach(() => {
    clearMemoryRateLimits()
  })

  it('enforces per-IP and per-email limits with 429 TOO_MANY_ATTEMPTS', async () => {
    const limiter = createRateLimiter([
      {
        name: 'forgot:ip',
        windowMs: 60_000,
        max: 4,
        key: (req) => req.ip ?? 'unknown',
      },
      {
        name: 'forgot:email',
        windowMs: 60_000,
        max: 2,
        key: (req) => {
          const email = (req.body as { email?: string }).email
          return email ? hashRateLimitKey(email) : null
        },
      },
    ])

    const next = vi.fn()
    const { res, headers } = mockRes()

    // Same email allowed twice
    await limiter(mockReq('1.1.1.1', { email: 'Doctor@Example.com' }), res, next)
    await limiter(mockReq('2.2.2.2', { email: 'doctor@example.com' }), res, next)
    expect(next).toHaveBeenCalledTimes(2)

    // 3rd attempt for same email fails even from a new IP
    await expect(
      limiter(mockReq('3.3.3.3', { email: 'doctor@example.com' }), res, next),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'TOO_MANY_ATTEMPTS',
    })
    expect(headers['retry-after']).toBeTruthy()
  })
})
