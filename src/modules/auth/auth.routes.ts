import { Router } from 'express'
import { requireStaffAuth } from '../../middlewares/auth.middleware.js'
import { createRateLimiter, hashRateLimitKey } from '../../middlewares/rateLimit.middleware.js'
import { validateBody } from '../../middlewares/validate.middleware.js'
import {
  acceptInviteController,
  forgotPasswordController,
  getInviteController,
  listSessionsController,
  loginController,
  logoutController,
  meController,
  refreshController,
  resetPasswordController,
  revokeAllSessionsController,
  revokeSessionController,
  signupController,
  twoFactorSetupStartController,
  twoFactorSetupVerifyController,
  twoFactorVerifyController,
  unlockController,
} from './auth.controller.js'
import {
  acceptInviteSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  twoFactorChallengeSchema,
  twoFactorVerifySchema,
  unlockSchema,
} from './auth.schemas.js'

const forgotRateLimiter = createRateLimiter([
  {
    name: 'forgot:ip',
    windowMs: 15 * 60_000,
    max: 10,
    key: (req) => req.ip ?? 'unknown',
  },
  {
    name: 'forgot:email',
    windowMs: 15 * 60_000,
    max: 3,
    key: (req) => {
      const email = (req.body as { email?: unknown } | undefined)?.email
      return typeof email === 'string' && email.trim().length > 0 ? hashRateLimitKey(email) : null
    },
  },
])

export const authRouter = Router()

authRouter.post('/signup', validateBody(signupSchema), signupController)
authRouter.get('/invite/:token', getInviteController)
authRouter.post(
  '/invite/:token/accept',
  validateBody(acceptInviteSchema),
  acceptInviteController,
)
authRouter.post('/login', validateBody(loginSchema), loginController)
authRouter.post(
  '/2fa/setup/start',
  validateBody(twoFactorChallengeSchema),
  twoFactorSetupStartController,
)
authRouter.post(
  '/2fa/setup/verify',
  validateBody(twoFactorVerifySchema),
  twoFactorSetupVerifyController,
)
authRouter.post('/2fa/verify', validateBody(twoFactorVerifySchema), twoFactorVerifyController)
authRouter.post('/refresh', refreshController)
authRouter.post('/logout', logoutController)
authRouter.post('/unlock', requireStaffAuth, validateBody(unlockSchema), unlockController)
authRouter.get('/sessions', requireStaffAuth, listSessionsController)
authRouter.delete('/sessions', requireStaffAuth, revokeAllSessionsController)
authRouter.delete('/sessions/:id', requireStaffAuth, revokeSessionController)
authRouter.post(
  '/forgot',
  validateBody(forgotPasswordSchema),
  forgotRateLimiter,
  forgotPasswordController,
)
authRouter.post('/reset', validateBody(resetPasswordSchema), resetPasswordController)
authRouter.get('/me', requireStaffAuth, meController)
