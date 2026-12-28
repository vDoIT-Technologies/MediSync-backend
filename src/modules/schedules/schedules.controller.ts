import type { Request, Response } from 'express'
import { sendNoContent, sendSuccess } from '../../utils/success.js'
import { createLeaveSchema, updateScheduleSchema } from './schedules.schemas.js'
import * as schedulesService from './schedules.service.js'

export async function getScheduleHandler(req: Request, res: Response) {
  const doctorId = String(req.params.id ?? '')
  const result = await schedulesService.getDoctorSchedule(req.clinicId!, doctorId)
  return sendSuccess(res, result)
}

export async function putScheduleHandler(req: Request, res: Response) {
  const doctorId = String(req.params.id ?? '')
  const input = updateScheduleSchema.parse(req.body)
  const result = await schedulesService.updateDoctorSchedule(
    req.clinicId!,
    doctorId,
    input,
    req.staffUser!,
  )
  return sendSuccess(res, result)
}

export async function createLeaveHandler(req: Request, res: Response) {
  const doctorId = String(req.params.id ?? '')
  const input = createLeaveSchema.parse(req.body)
  const result = await schedulesService.createDoctorLeave(
    req.clinicId!,
    doctorId,
    input,
    req.staffUser!,
  )
  return sendSuccess(res, result)
}

export async function deleteLeaveHandler(req: Request, res: Response) {
  const doctorId = String(req.params.id ?? '')
  const leaveId = String(req.params.leaveId ?? '')
  await schedulesService.deleteDoctorLeave(req.clinicId!, doctorId, leaveId, req.staffUser!)
  return sendNoContent(res)
}
