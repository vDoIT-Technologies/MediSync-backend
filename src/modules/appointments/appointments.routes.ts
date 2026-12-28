import { Router } from 'express'
import {
  requireClinicScope,
  requirePermission,
  requireStaffAuth,
} from '../../middlewares/auth.middleware.js'
import {
  createAppointmentHandler,
  getAppointmentHandler,
  listAppointmentsHandler,
  patchAppointmentHandler,
  walkInHandler,
} from './appointments.controller.js'

export const appointmentsRouter = Router()

appointmentsRouter.use(requireStaffAuth, requireClinicScope)

appointmentsRouter.get('/', listAppointmentsHandler)
appointmentsRouter.post('/', requirePermission('appointment.manage'), createAppointmentHandler)
appointmentsRouter.get('/:id', getAppointmentHandler)
appointmentsRouter.patch('/:id', requirePermission('queue.manage'), patchAppointmentHandler)

export const walkInRouter = Router()
walkInRouter.post(
  '/',
  requireStaffAuth,
  requireClinicScope,
  requirePermission('queue.manage'),
  walkInHandler,
)
