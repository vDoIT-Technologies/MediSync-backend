import { Router } from 'express'
import {
  requireClinicScope,
  requirePermission,
  requireStaffAuth,
} from '../../middlewares/auth.middleware.js'
import { validateBody } from '../../middlewares/validate.middleware.js'
import { getClinicController, updateClinicController } from './clinic.controller.js'
import { updateClinicSchema } from './clinic.schemas.js'

export const clinicRouter = Router()

clinicRouter.get('/', requireStaffAuth, requireClinicScope, getClinicController)
clinicRouter.patch(
  '/',
  requireStaffAuth,
  requireClinicScope,
  requirePermission('clinic.manage'),
  validateBody(updateClinicSchema),
  updateClinicController,
)
