import { Router } from 'express'
import { validateBody } from '../../middlewares/validate.middleware.js'
import {
  logoutPatientController,
  refreshPatientSessionController,
  sendPatientOtpController,
  verifyPatientOtpController,
} from './patientAuth.controller.js'
import { patientOtpSchema, patientVerifyOtpSchema } from './patientAuth.schemas.js'

export const patientAuthRouter = Router()

patientAuthRouter.post('/otp', validateBody(patientOtpSchema), sendPatientOtpController)
patientAuthRouter.post('/verify', validateBody(patientVerifyOtpSchema), verifyPatientOtpController)
patientAuthRouter.post('/refresh', refreshPatientSessionController)
patientAuthRouter.post('/logout', logoutPatientController)
