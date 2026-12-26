import type { Request, Response } from 'express'
import { env } from '../../config/env.js'
import { sendNoContent, sendSuccess } from '../../utils/success.js'
import type {
  AcceptInviteInput,
  ForgotPasswordInput,
  LoginInput,
  ResetPasswordInput,
  SignupInput,
  TwoFactorChallengeInput,
  TwoFactorVerifyInput,
  UnlockInput,
} from './auth.schemas.js'
import {
  STAFF_REFRESH_COOKIE,
  STAFF_SESSION_TTL_MS,
  authService,
  type SessionMeta,
} from './auth.service.js'
import { verifyStaffAccessToken } from './jwt.js'

const COOKIE_MAX_AGE_MS = STAFF_SESSION_TTL_MS

function getSessionMeta(req: Request): SessionMeta {
  return {
    ip: req.ip,
    userAgent:
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
    requestId: req.requestId,
  }
}

function setRefreshCookie(res: Response, refreshToken: string): void {
  res.cookie(STAFF_REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/api/auth',
    maxAge: COOKIE_MAX_AGE_MS,
  })
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(STAFF_REFRESH_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/api/auth',
  })
}

export async function loginController(req: Request, res: Response): Promise<Response> {
  const result = await authService.login(req.body as LoginInput, getSessionMeta(req))
  if (result.refreshToken) {
    setRefreshCookie(res, result.refreshToken)
  }
  return sendSuccess(res, result.body)
}

export async function twoFactorSetupStartController(
  req: Request,
  res: Response,
): Promise<Response> {
  const result = await authService.startTwoFactorSetup(req.body as TwoFactorChallengeInput)
  return sendSuccess(res, result)
}

export async function twoFactorSetupVerifyController(
  req: Request,
  res: Response,
): Promise<Response> {
  const result = await authService.verifyTwoFactorSetup(
    req.body as TwoFactorVerifyInput,
    getSessionMeta(req),
  )
  setRefreshCookie(res, result.refreshToken)
  return sendSuccess(res, result.body)
}

export async function twoFactorVerifyController(req: Request, res: Response): Promise<Response> {
  const result = await authService.verifyTwoFactor(
    req.body as TwoFactorVerifyInput,
    getSessionMeta(req),
  )
  setRefreshCookie(res, result.refreshToken)
  return sendSuccess(res, result.body)
}

export async function refreshController(req: Request, res: Response): Promise<Response> {
  const rawToken = req.cookies?.[STAFF_REFRESH_COOKIE] as string | undefined
  try {
    const result = await authService.refreshSession(rawToken, getSessionMeta(req))
    setRefreshCookie(res, result.refreshToken)
    return sendSuccess(res, result.body)
  } catch (err) {
    clearRefreshCookie(res)
    throw err
  }
}

export async function logoutController(req: Request, res: Response): Promise<Response> {
  const rawToken = req.cookies?.[STAFF_REFRESH_COOKIE] as string | undefined
  const authHeader = req.headers.authorization
  const bearer =
    typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : ''
  const bearerPayload = bearer ? verifyStaffAccessToken(bearer) : null
  await authService.logout(rawToken, bearerPayload?.sub, getSessionMeta(req))
  clearRefreshCookie(res)
  return sendNoContent(res)
}

export async function unlockController(req: Request, res: Response): Promise<Response> {
  await authService.unlock(req.staffUser!.id, req.body as UnlockInput, getSessionMeta(req))
  return sendNoContent(res)
}

export async function listSessionsController(req: Request, res: Response): Promise<Response> {
  const rawToken = req.cookies?.[STAFF_REFRESH_COOKIE] as string | undefined
  const sessions = await authService.listSessions(req.staffUser!.id, rawToken)
  return sendSuccess(res, { sessions })
}

export async function revokeSessionController(req: Request, res: Response): Promise<Response> {
  const rawToken = req.cookies?.[STAFF_REFRESH_COOKIE] as string | undefined
  const sessionId = String(req.params.id ?? '')
  const { isCurrent } = await authService.revokeSession(
    req.staffUser!.id,
    sessionId,
    rawToken,
    getSessionMeta(req),
  )
  if (isCurrent) {
    clearRefreshCookie(res)
  }
  return sendNoContent(res)
}

export async function revokeAllSessionsController(req: Request, res: Response): Promise<Response> {
  await authService.revokeAllSessions(req.staffUser!.id, getSessionMeta(req))
  clearRefreshCookie(res)
  return sendNoContent(res)
}

export async function forgotPasswordController(req: Request, res: Response): Promise<Response> {
  await authService.forgotPassword(req.body as ForgotPasswordInput, getSessionMeta(req))
  return sendNoContent(res)
}

export async function resetPasswordController(req: Request, res: Response): Promise<Response> {
  await authService.resetPassword(req.body as ResetPasswordInput, getSessionMeta(req))
  clearRefreshCookie(res)
  return sendNoContent(res)
}

export async function signupController(req: Request, res: Response): Promise<Response> {
  const result = await authService.signup(req.body as SignupInput, getSessionMeta(req))
  return sendSuccess(res, result, 201)
}

export async function getInviteController(req: Request, res: Response): Promise<Response> {
  const invite = await authService.getInvite(String(req.params.token ?? ''))
  return sendSuccess(res, invite)
}

export async function acceptInviteController(req: Request, res: Response): Promise<Response> {
  const result = await authService.acceptInvite(
    String(req.params.token ?? ''),
    req.body as AcceptInviteInput,
    getSessionMeta(req),
  )
  if (result.refreshToken) {
    setRefreshCookie(res, result.refreshToken)
  }
  return sendSuccess(res, result.body)
}

export async function meController(req: Request, res: Response): Promise<Response> {
  return sendSuccess(res, req.staffUser)
}
