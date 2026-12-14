import { Router } from 'express'
import { requireStaffAuth } from '../../middlewares/auth.middleware.js'
import { validateBody } from '../../middlewares/validate.middleware.js'
import {
  loginController,
  logoutController,
  meController,
  refreshController,
  twoFactorSetupStartController,
  twoFactorSetupVerifyController,
  twoFactorVerifyController,
} from './auth.controller.js'
import { loginSchema, twoFactorChallengeSchema, twoFactorVerifySchema } from './auth.schemas.js'

export const authRouter = Router()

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
authRouter.get('/me', requireStaffAuth, meController)
