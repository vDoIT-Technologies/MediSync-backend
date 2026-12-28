import { Router } from 'express'
import {
  requireClinicScope,
  requirePermission,
  requireStaffAuth,
} from '../../middlewares/auth.middleware.js'
import {
  createLeaveHandler,
  deleteLeaveHandler,
  getScheduleHandler,
  putScheduleHandler,
} from './schedules.controller.js'

export const schedulesRouter = Router()

schedulesRouter.use(requireStaffAuth, requireClinicScope)

schedulesRouter.get('/:id/schedule', getScheduleHandler)
schedulesRouter.put('/:id/schedule', requirePermission('schedule.manage'), putScheduleHandler)
schedulesRouter.post('/:id/leaves', requirePermission('schedule.manage'), createLeaveHandler)
schedulesRouter.delete(
  '/:id/leaves/:leaveId',
  requirePermission('schedule.manage'),
  deleteLeaveHandler,
)
