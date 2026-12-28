import { createHash } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { logger } from '../config/logger.js'
import { redis } from '../config/redis.js'
import { AppError } from '../utils/error.js'

interface RateLimitBucket {
  count: number
  resetAt: number
}

export interface RateLimitRule {
  name: string
  windowMs: number
  max: number
  key: (req: Request) => string | null
}

const memoryBuckets = new Map<string, RateLimitBucket>()

export function hashRateLimitKey(value: string): string {
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex').slice(0, 32)
}

async function incrementRedis(
  bucketKey: string,
  windowMs: number,
): Promise<{ count: number; ttlMs: number } | null> {
  if (redis.status !== 'ready') {
    return null
  }

  try {
    const count = await redis.incr(bucketKey)
    let ttlMs = await redis.pttl(bucketKey)
    if (count === 1 || ttlMs < 0) {
      await redis.pexpire(bucketKey, windowMs)
      ttlMs = windowMs
    }
    return { count, ttlMs }
  } catch (err) {
    logger.warn({ err, bucketKey }, 'Redis rate limit failed; falling back to memory store')
    return null
  }
}

function incrementMemory(bucketKey: string, windowMs: number): { count: number; ttlMs: number } {
  const now = Date.now()
  const existing = memoryBuckets.get(bucketKey)

  if (!existing || existing.resetAt <= now) {
    const next: RateLimitBucket = { count: 1, resetAt: now + windowMs }
    memoryBuckets.set(bucketKey, next)
    // Light opportunistic pruning if the map grows large
    if (memoryBuckets.size > 10_000) {
      for (const [k, v] of memoryBuckets) {
        if (v.resetAt <= now) memoryBuckets.delete(k)
      }
    }
    return { count: 1, ttlMs: windowMs }
  }

  existing.count += 1
  return { count: existing.count, ttlMs: Math.max(0, existing.resetAt - now) }
}

/**
 * Creates an Express middleware enforcing one or more fixed-window rate limit rules.
 * Uses Redis when connected and falls back to an in-memory map if Redis is unavailable.
 */
export function createRateLimiter(
  rules: RateLimitRule[],
  errorCode = 'TOO_MANY_ATTEMPTS',
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    for (const rule of rules) {
      const rawKey = rule.key(req)
      if (!rawKey) continue

      const bucketKey = `rl:${rule.name}:${rawKey}`
      const hit =
        (await incrementRedis(bucketKey, rule.windowMs)) ?? incrementMemory(bucketKey, rule.windowMs)

      if (hit.count > rule.max) {
        const retryAfterSec = Math.max(1, Math.ceil(hit.ttlMs / 1000))
        res.setHeader('Retry-After', String(retryAfterSec))
        throw AppError.tooManyRequests(
          'Too many attempts. Please wait a few minutes.',
          errorCode,
        )
      }
    }

    next()
  }
}

/** Clears the in-memory fallback buckets (useful in unit tests). */
export function clearMemoryRateLimits(): void {
  memoryBuckets.clear()
}
