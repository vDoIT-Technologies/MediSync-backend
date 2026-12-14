import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Role } from '@prisma/client'
import { env } from '../../config/env.js'

export interface StaffJwtPayload {
  sub: string
  clinicId: string | null
  role: Role
  type: 'staff'
  iat: number
  exp: number
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url')
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url')
}

export function signStaffAccessToken(params: {
  userId: string
  clinicId: string | null
  role: Role
  ttlMinutes?: number
}): string {
  const nowSec = Math.floor(Date.now() / 1000)
  const ttlSec = (params.ttlMinutes ?? env.JWT_ACCESS_TTL_MIN) * 60

  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: params.userId,
      clinicId: params.clinicId,
      role: params.role,
      type: 'staff',
      iat: nowSec,
      exp: nowSec + ttlSec,
    } satisfies StaffJwtPayload),
  )

  const signingInput = `${header}.${payload}`
  const signature = createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update(signingInput)
    .digest('base64url')

  return `${signingInput}.${signature}`
}

export function verifyStaffAccessToken(token: string): StaffJwtPayload | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null

  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string]
  const signingInput = `${headerPart}.${payloadPart}`
  const expectedSig = createHmac('sha256', env.JWT_ACCESS_SECRET).update(signingInput).digest()

  let actualSig: Buffer
  try {
    actualSig = base64UrlDecode(signaturePart)
  } catch {
    return null
  }

  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null
  }

  try {
    const parsed = JSON.parse(
      base64UrlDecode(payloadPart).toString('utf8'),
    ) as Partial<StaffJwtPayload>
    if (
      parsed.type !== 'staff' ||
      typeof parsed.sub !== 'string' ||
      typeof parsed.role !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null
    }
    if (parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null
    }
    return parsed as StaffJwtPayload
  } catch {
    return null
  }
}
