import type { Request, Response } from 'express'
import { env } from '../../config/env.js'
import { sendNoContent, sendSuccess } from '../../utils/success.js'
import type { PatientOtpInput, PatientVerifyOtpInput } from './patientAuth.schemas.js'
import {
  PATIENT_REFRESH_COOKIE,
  PATIENT_SESSION_TTL_MS,
  patientAuthService,
  type PatientAuthMeta,
} from './patientAuth.service.js'

function getMeta(req: Request): PatientAuthMeta {
  return {
    ip: req.ip,
    requestId: req.requestId,
  }
}

function setPatientRefreshCookie(res: Response, refreshToken: string): void {
  res.cookie(PATIENT_REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/api/patient/auth',
    maxAge: PATIENT_SESSION_TTL_MS,
  })
}

function clearPatientRefreshCookie(res: Response): void {
  res.clearCookie(PATIENT_REFRESH_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/api/patient/auth',
  })
}

export async function sendPatientOtpController(req: Request, res: Response): Promise<Response> {
  await patientAuthService.sendOtp(req.body as PatientOtpInput)
  return sendNoContent(res)
}

export async function verifyPatientOtpController(req: Request, res: Response): Promise<Response> {
  const result = await patientAuthService.verifyOtp(req.body as PatientVerifyOtpInput, getMeta(req))
  setPatientRefreshCookie(res, result.refreshToken)
  return sendSuccess(res, result.body)
}

export async function refreshPatientSessionController(
  req: Request,
  res: Response,
): Promise<Response> {
  const rawToken = req.cookies?.[PATIENT_REFRESH_COOKIE] as string | undefined
  try {
    const result = await patientAuthService.refreshSession(rawToken)
    setPatientRefreshCookie(res, result.refreshToken)
    return sendSuccess(res, result.body)
  } catch (err) {
    clearPatientRefreshCookie(res)
    throw err
  }
}

export async function logoutPatientController(req: Request, res: Response): Promise<Response> {
  const rawToken = req.cookies?.[PATIENT_REFRESH_COOKIE] as string | undefined
  await patientAuthService.logout(rawToken, getMeta(req))
  clearPatientRefreshCookie(res)
  return sendNoContent(res)
}
