import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import { getAvailableSlots, slotsQuerySchema } from '../slots/slots.service.js'
import { createHoldSchema, createPatientBookingSchema } from './publicBooking.schemas.js'
import * as publicBookingService from './publicBooking.service.js'

export async function getPublicClinicHandler(req: Request, res: Response) {
  const slug = String(req.params.slug ?? '')
  const clinic = await publicBookingService.getPublicClinicBySlug(slug)
  return sendSuccess(res, clinic)
}

export async function getPublicSlotsHandler(req: Request, res: Response) {
  const slug = String(req.params.slug ?? '')
  const query = slotsQuerySchema.parse(req.query)
  const slots = await publicBookingService.getPublicClinicSlots(slug, query)
  return sendSuccess(res, slots)
}

export async function createHoldHandler(req: Request, res: Response) {
  const slug = String(req.params.slug ?? '')
  const input = createHoldSchema.parse(req.body)
  const hold = await publicBookingService.createSlotHold(slug, input)
  return sendSuccess(res, hold)
}

export async function createPatientBookingHandler(req: Request, res: Response) {
  const input = createPatientBookingSchema.parse(req.body)
  const result = await publicBookingService.createPatientBooking(
    req.patientSession!.clinicId,
    req.patientSession!.phone,
    input,
    req.ip,
  )
  return sendSuccess(res, result)
}

export async function getPatientSlotsHandler(req: Request, res: Response) {
  const query = slotsQuerySchema.parse(req.query)
  const slots = await getAvailableSlots({
    clinicId: req.patientSession!.clinicId,
    doctorId: query.doctorId,
    day: query.day,
    type: query.type,
    holdId: query.holdId,
  })
  return sendSuccess(res, slots)
}
