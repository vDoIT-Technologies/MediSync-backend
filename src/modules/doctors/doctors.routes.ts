import { Router } from 'express'
import {
  requireClinicScope,
  requirePermission,
  requireStaffAuth,
} from '../../middlewares/auth.middleware.js'
import { validateBody } from '../../middlewares/validate.middleware.js'
import {
  createDoctorController,
  listDoctorsController,
  updateDoctorController,
} from './doctors.controller.js'
import { createDoctorSchema, updateDoctorSchema } from './doctors.schemas.js'

export const doctorsRouter = Router()

doctorsRouter.get('/', requireStaffAuth, requireClinicScope, listDoctorsController)
doctorsRouter.post(
  '/',
  requireStaffAuth,
  requireClinicScope,
  requirePermission('staff.manage'),
  validateBody(createDoctorSchema),
  createDoctorController,
)
doctorsRouter.patch(
  '/:id',
  requireStaffAuth,
  requireClinicScope,
  requirePermission('staff.manage'),
  validateBody(updateDoctorSchema),
  updateDoctorController,
)
