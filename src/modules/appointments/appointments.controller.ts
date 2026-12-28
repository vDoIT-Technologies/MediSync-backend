import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import {
  createAppointmentSchema,
  listAppointmentsQuerySchema,
  patchAppointmentSchema,
  walkInSchema,
} from './appointments.schemas.js'
import * as appointmentsService from './appointments.service.js'

export async function listAppointmentsHandler(req: Request, res: Response) {
  const query = listAppointmentsQuerySchema.parse(req.query)
  const items = await appointmentsService.listAppointments(
    req.clinicId!,
    query,
    req.staffUser!.permissions,
  )
  return sendSuccess(res, items)
}

export async function getAppointmentHandler(req: Request, res: Response) {
  const id = String(req.params.id ?? '')
  const item = await appointmentsService.getAppointmentById(
    req.clinicId!,
    id,
    req.staffUser!.permissions,
  )
  return sendSuccess(res, item)
}

export async function createAppointmentHandler(req: Request, res: Response) {
  const input = createAppointmentSchema.parse(req.body)
  const item = await appointmentsService.createReceptionAppointment(
    req.clinicId!,
    input,
    req.staffUser!.permissions,
  )
  return sendSuccess(res, item)
}

export async function patchAppointmentHandler(req: Request, res: Response) {
  const id = String(req.params.id ?? '')
  const input = patchAppointmentSchema.parse(req.body)
  const item = await appointmentsService.updateAppointmentStatus(
    req.clinicId!,
    id,
    input,
    req.staffUser!.permissions,
  )
  return sendSuccess(res, item)
}

export async function walkInHandler(req: Request, res: Response) {
  const input = walkInSchema.parse(req.body)
  const item = await appointmentsService.createWalkIn(
    req.clinicId!,
    input,
    req.staffUser!.permissions,
    {
      staffUser: req.staffUser,
      ip: req.ip,
      requestId: req.requestId,
    },
  )
  return sendSuccess(res, item)
}
