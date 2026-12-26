import type { Request, Response } from 'express'
import { prisma } from '../../config/db.js'
import { AppError } from '../../utils/error.js'
import { sendNoContent, sendSuccess } from '../../utils/success.js'
import { toStaffUserDto } from '../auth/auth.service.js'
import { verifyPatientAccessToken, verifyStaffAccessToken } from '../auth/jwt.js'
import type { CallStatsInput, EndCallInput } from './calls.schemas.js'
import { callsService, type CallCaller } from './calls.service.js'

function extractBearer(req: Request): string {
  const header = req.headers.authorization
  return typeof header === 'string' && header.startsWith('Bearer ')
    ? header.slice('Bearer '.length).trim()
    : ''
}

async function resolveCaller(req: Request): Promise<CallCaller> {
  const token = extractBearer(req)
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
    const dto = toStaffUserDto(user)
    return {
      kind: 'staff',
      userId: dto.id,
      clinicId: user.clinicId,
      canWriteVisit: dto.permissions.includes('visit.write'),
    }
  }

  const patientPayload = verifyPatientAccessToken(token)
  if (patientPayload) {
    return {
      kind: 'patient',
      phone: patientPayload.phone,
      clinicId: patientPayload.clinicId,
    }
  }

  throw AppError.unauthorized('Session expired', 'UNAUTHENTICATED')
}

function staffCallerFromReq(req: Request): Extract<CallCaller, { kind: 'staff' }> {
  const user = req.staffUser!
  if (!user.clinicId) {
    throw AppError.forbidden('Clinic context required', 'FORBIDDEN')
  }
  return {
    kind: 'staff',
    userId: user.id,
    clinicId: user.clinicId,
    canWriteVisit: user.permissions.includes('visit.write'),
  }
}

function patientCallerFromReq(req: Request): Extract<CallCaller, { kind: 'patient' }> {
  const ps = req.patientSession!
  return {
    kind: 'patient',
    phone: ps.phone,
    clinicId: ps.clinicId,
  }
}

export async function getCallInfoController(req: Request, res: Response): Promise<Response> {
  const caller = await resolveCaller(req)
  const info = await callsService.getCallInfo(String(req.params.appointmentId ?? ''), caller)
  return sendSuccess(res, info)
}

export async function recordConsentController(req: Request, res: Response): Promise<Response> {
  await callsService.recordConsent(
    String(req.params.appointmentId ?? ''),
    patientCallerFromReq(req),
    req.ip,
  )
  return sendNoContent(res)
}

export async function markWaitingController(req: Request, res: Response): Promise<Response> {
  await callsService.markWaiting(String(req.params.appointmentId ?? ''), patientCallerFromReq(req))
  return sendNoContent(res)
}

export async function issueCallTokenController(req: Request, res: Response): Promise<Response> {
  const caller = await resolveCaller(req)
  const token = await callsService.issueCallToken(String(req.params.appointmentId ?? ''), caller)
  return sendSuccess(res, token)
}

export async function admitPatientController(req: Request, res: Response): Promise<Response> {
  await callsService.admitPatient(
    String(req.params.appointmentId ?? ''),
    staffCallerFromReq(req),
  )
  return sendNoContent(res)
}

export async function endCallController(req: Request, res: Response): Promise<Response> {
  await callsService.endCall(
    String(req.params.appointmentId ?? ''),
    staffCallerFromReq(req),
    req.body as EndCallInput,
  )
  return sendNoContent(res)
}

export async function recordStatsController(req: Request, res: Response): Promise<Response> {
  const caller = await resolveCaller(req)
  await callsService.recordStats(
    String(req.params.appointmentId ?? ''),
    caller,
    req.body as CallStatsInput,
  )
  return sendNoContent(res)
}
