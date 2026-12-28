import { Router } from 'express'
import { requireClinicScope, requireStaffAuth } from '../../middlewares/auth.middleware.js'
import { getSlotsHandler } from './slots.controller.js'

export const slotsRouter = Router()

slotsRouter.get('/', requireStaffAuth, requireClinicScope, getSlotsHandler)
