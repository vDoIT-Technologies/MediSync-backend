import type { NextFunction, Request, Response } from 'express'
import { prisma } from '../config/db.js'
import { toStaffUserDto, type StaffUserDto } from '../modules/auth/auth.service.js'
import { verifyStaffAccessToken } from '../modules/auth/jwt.js'
import type { Permission } from '../modules/auth/permissions.js'
import { AppError } from '../utils/error.js'

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      staffUser?: StaffUserDto
    }
  }
}

export async function requireStaffAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization
  const token =
    typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : ''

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
