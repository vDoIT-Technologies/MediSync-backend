import { Router } from 'express'
import {
  requireClinicScope,
  requirePermission,
  requireStaffAuth,
} from '../../middlewares/auth.middleware.js'
import { listPatientAuditLogsController } from './audit.controller.js'

export const auditRouter = Router()

auditRouter.get(
  '/patients/:patientId',
  requireStaffAuth,
  requireClinicScope,
  requirePermission('clinic.manage'),
  listPatientAuditLogsController,
)
