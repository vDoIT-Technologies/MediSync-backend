import { Router } from 'express'
import {
  requirePatientAuth,
  requirePermission,
  requireStaffAuth,
} from '../../middlewares/auth.middleware.js'
import { validateBody } from '../../middlewares/validate.middleware.js'
import {
  admitPatientController,
  endCallController,
  getCallInfoController,
  issueCallTokenController,
  markWaitingController,
  recordConsentController,
  recordStatsController,
} from './calls.controller.js'
import { callStatsSchema, endCallSchema } from './calls.schemas.js'

export const callsRouter = Router()

callsRouter.get('/:appointmentId', getCallInfoController)
callsRouter.post('/:appointmentId/consent', requirePatientAuth, recordConsentController)
callsRouter.post('/:appointmentId/waiting', requirePatientAuth, markWaitingController)
callsRouter.post('/:appointmentId/token', issueCallTokenController)
callsRouter.post(
  '/:appointmentId/admit',
  requireStaffAuth,
  requirePermission('visit.write'),
  admitPatientController,
)
callsRouter.post(
  '/:appointmentId/end',
  requireStaffAuth,
  requirePermission('visit.write'),
  validateBody(endCallSchema),
  endCallController,
)
callsRouter.post('/:appointmentId/stats', validateBody(callStatsSchema), recordStatsController)
