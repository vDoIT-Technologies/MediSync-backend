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

export interface PatientJwtPayload {
  sub: string // E.164 phone
  phone: string
  clinicId: string
  type: 'patient'
  iat: number
  exp: number
}

export interface CallJwtPayload {
  sub: string // doctor userId or patient phone
  role: 'doctor' | 'patient'
  appointmentId: string
  clinicId: string
  room: string
  type: 'call'
  iat: number
  exp: number
}

export function signCallAccessToken(params: {
  subject: string
  role: 'doctor' | 'patient'
  appointmentId: string
  clinicId: string
  room: string
  ttlMinutes?: number
}): string {
  const nowSec = Math.floor(Date.now() / 1000)
  const ttlSec = (params.ttlMinutes ?? 60) * 60

  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: params.subject,
      role: params.role,
      appointmentId: params.appointmentId,
      clinicId: params.clinicId,
      room: params.room,
      type: 'call',
      iat: nowSec,
      exp: nowSec + ttlSec,
    } satisfies CallJwtPayload),
  )

  const signingInput = `${header}.${payload}`
  const signature = createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update(signingInput)
    .digest('base64url')

  return `${signingInput}.${signature}`
}

export function verifyCallAccessToken(token: string): CallJwtPayload | null {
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
    ) as Partial<CallJwtPayload>
    if (
      parsed.type !== 'call' ||
      (parsed.role !== 'doctor' && parsed.role !== 'patient') ||
      typeof parsed.sub !== 'string' ||
      typeof parsed.appointmentId !== 'string' ||
      typeof parsed.clinicId !== 'string' ||
      typeof parsed.room !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null
    }
    if (parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null
    }
    return parsed as CallJwtPayload
  } catch {
    return null
  }
}

export function signPatientAccessToken(params: {
  phone: string
  clinicId: string
  ttlMinutes?: number
}): string {
  const nowSec = Math.floor(Date.now() / 1000)
  const ttlSec = (params.ttlMinutes ?? env.JWT_ACCESS_TTL_MIN) * 60

  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: params.phone,
      phone: params.phone,
      clinicId: params.clinicId,
      type: 'patient',
      iat: nowSec,
      exp: nowSec + ttlSec,
    } satisfies PatientJwtPayload),
  )

  const signingInput = `${header}.${payload}`
  const signature = createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update(signingInput)
    .digest('base64url')

  return `${signingInput}.${signature}`
}

export function verifyPatientAccessToken(token: string): PatientJwtPayload | null {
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
    ) as Partial<PatientJwtPayload>
    if (
      parsed.type !== 'patient' ||
      typeof parsed.phone !== 'string' ||
      typeof parsed.clinicId !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null
    }
    if (parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null
    }
    return parsed as PatientJwtPayload
  } catch {
    return null
  }
}
