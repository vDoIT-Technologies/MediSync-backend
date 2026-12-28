import { Router } from 'express'
import {
  requireAnyPermission,
  requireClinicScope,
  requirePermission,
  requireStaffAuth,
} from '../../middlewares/auth.middleware.js'
import {
  createPatientHandler,
  matchPatientsHandler,
  mergePatientsHandler,
  searchPatientsHandler,
} from './patients.controller.js'

export const patientsRouter = Router()

patientsRouter.use(requireStaffAuth, requireClinicScope)

patientsRouter.post(
  '/search',
  requireAnyPermission('patient.read', 'patient.read.limited'),
  searchPatientsHandler,
)
patientsRouter.post('/match', matchPatientsHandler)
patientsRouter.post('/', requirePermission('patient.write'), createPatientHandler)
patientsRouter.post(
  '/merge',
  requirePermission('clinic.manage'),
  requirePermission('patient.write'),
  mergePatientsHandler,
)
