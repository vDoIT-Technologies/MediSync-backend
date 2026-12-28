import { Router } from 'express'
import { requirePatientAuth } from '../../middlewares/auth.middleware.js'
import { createRateLimiter } from '../../middlewares/rateLimit.middleware.js'
import {
  createHoldHandler,
  createPatientBookingHandler,
  getPatientSlotsHandler,
  getPublicClinicHandler,
  getPublicSlotsHandler,
} from './publicBooking.controller.js'

const publicRateLimit = createRateLimiter([
  {
    name: 'public:booking',
    windowMs: 60_000,
    max: 60,
    key: (req) => req.ip ?? 'unknown',
  },
])

export const publicClinicsRouter = Router()

publicClinicsRouter.use(publicRateLimit)
publicClinicsRouter.get('/:slug', getPublicClinicHandler)
publicClinicsRouter.get('/:slug/slots', getPublicSlotsHandler)
publicClinicsRouter.post('/:slug/holds', createHoldHandler)

export const patientBookingRouter = Router()
patientBookingRouter.post('/bookings', requirePatientAuth, createPatientBookingHandler)
patientBookingRouter.get('/slots', requirePatientAuth, getPatientSlotsHandler)
