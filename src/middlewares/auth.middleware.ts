import type { NextFunction, Request, Response } from 'express'
import { prisma } from '../config/db.js'
import { toStaffUserDto, type StaffUserDto } from '../modules/auth/auth.service.js'
import { verifyPatientAccessToken, verifyStaffAccessToken } from '../modules/auth/jwt.js'
import type { Permission } from '../modules/auth/permissions.js'
import { AppError } from '../utils/error.js'

export interface PatientAuthContext {
  phone: string
  clinicId: string
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      staffUser?: StaffUserDto
      clinicId?: string
      patientSession?: PatientAuthContext
    }
  }
}

function extractBearerToken(req: Request): string {
  const authHeader = req.headers.authorization
  return typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : ''
}

export async function requireStaffAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req)

  if (!token) {
    throw AppError.unauthorized('Authentication required', 'UNAUTHENTICATED')
  }

  const payload = verifyStaffAccessToken(token)
  if (!payload) {
    throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    include: { doctor: { select: { id: true } } },
  })

  if (!user || user.status !== 'active') {
    throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
  }

  req.staffUser = toStaffUserDto(user)
  if (user.clinicId) {
    req.clinicId = user.clinicId
  }
  next()
}

export async function requirePatientAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req)

  if (!token) {
    throw AppError.unauthorized('Authentication required', 'UNAUTHENTICATED')
  }

  const payload = verifyPatientAccessToken(token)
  if (!payload) {
    throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
  }

  req.patientSession = {
    phone: payload.phone,
    clinicId: payload.clinicId,
  }
  req.clinicId = payload.clinicId
  next()
}

/** Ensures the authenticated staff user belongs to a clinic and attaches `req.clinicId` from the token. */
export function requireClinicScope(req: Request, _res: Response, next: NextFunction): void {
  if (!req.staffUser) {
    throw AppError.unauthorized('Authentication required', 'UNAUTHENTICATED')
  }
  if (!req.staffUser.clinicId) {
    throw AppError.forbidden('Clinic context required', 'FORBIDDEN')
  }
  req.clinicId = req.staffUser.clinicId
  next()
}

export function requirePermission(permission: Permission) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.staffUser) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHENTICATED')
    }
    if (!req.staffUser.permissions.includes(permission)) {
      throw AppError.forbidden('Not allowed', 'FORBIDDEN')
    }
    next()
  }
}

export function requireAnyPermission(...permissions: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.staffUser) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHENTICATED')
    }
    if (!permissions.some((p) => req.staffUser!.permissions.includes(p))) {
      throw AppError.forbidden('Not allowed', 'FORBIDDEN')
    }
    next()
  }
}

/**
 * Accepts either a valid staff Bearer token (with clinicId) or a patient Bearer token.
 * Used by shared endpoints like `/api/files/presign` and `/api/files/:fileId/url`.
 */
export async function requireStaffOrPatientAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req)
  if (!token) {
    throw AppError.unauthorized('Authentication required', 'UNAUTHENTICATED')
  }

  const staffPayload = verifyStaffAccessToken(token)
  if (staffPayload) {
    const user = await prisma.user.findUnique({
      where: { id: staffPayload.sub },
      include: { doctor: { select: { id: true } } },
    })
    if (!user || user.status !== 'active' || !user.clinicId) {
      throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
    }
    req.staffUser = toStaffUserDto(user)
    req.clinicId = user.clinicId
    next()
    return
  }

  const patientPayload = verifyPatientAccessToken(token)
  if (patientPayload) {
    req.patientSession = {
      phone: patientPayload.phone,
      clinicId: patientPayload.clinicId,
    }
    req.clinicId = patientPayload.clinicId
    next()
    return
  }

  throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
}
