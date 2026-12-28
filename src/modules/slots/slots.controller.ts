import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import { getAvailableSlots, slotsQuerySchema } from './slots.service.js'

export async function getSlotsHandler(req: Request, res: Response) {
  const query = slotsQuerySchema.parse(req.query)
  const slots = await getAvailableSlots({
    clinicId: req.clinicId!,
    doctorId: query.doctorId,
    day: query.day,
    type: query.type,
    holdId: query.holdId,
  })
  return sendSuccess(res, slots)
}
