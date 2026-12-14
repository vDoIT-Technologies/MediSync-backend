import type { Request, Response } from 'express'
import { env } from '../../config/env.js'
import { sendNoContent, sendSuccess } from '../../utils/success.js'
import type { LoginInput, TwoFactorChallengeInput, TwoFactorVerifyInput } from './auth.schemas.js'
import { STAFF_REFRESH_COOKIE, authService, type SessionMeta } from './auth.service.js'

const COOKIE_MAX_AGE_MS = env.JWT_REFRESH_TTL_HOURS * 3600_000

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
  await authService.logout(rawToken)
  clearRefreshCookie(res)
  return sendNoContent(res)
}

export async function meController(req: Request, res: Response): Promise<Response> {
  return sendSuccess(res, req.staffUser)
}
