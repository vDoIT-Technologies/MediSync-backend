import { Router } from 'express'
import {
  requireClinicScope,
  requirePermission,
  requireStaffAuth,
} from '../../middlewares/auth.middleware.js'
import { validateBody } from '../../middlewares/validate.middleware.js'
import {
  inviteStaffController,
  listStaffController,
  updateStaffStatusController,
} from './staff.controller.js'
import { inviteStaffSchema, updateStaffStatusSchema } from './staff.schemas.js'

export const staffRouter = Router()

staffRouter.get(
  '/',
  requireStaffAuth,
  requireClinicScope,
  requirePermission('staff.manage'),
  listStaffController,
)
staffRouter.post(
  '/invite',
  requireStaffAuth,
  requireClinicScope,
  requirePermission('staff.manage'),
  validateBody(inviteStaffSchema),
  inviteStaffController,
)
staffRouter.patch(
  '/:id',
  requireStaffAuth,
  requireClinicScope,
  requirePermission('staff.manage'),
  validateBody(updateStaffStatusSchema),
  updateStaffStatusController,
)
