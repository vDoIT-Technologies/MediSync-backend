import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import { getTenantClinicId } from '../../utils/tenancy.js'
import type { UpdateClinicInput } from './clinic.schemas.js'
import { clinicService } from './clinic.service.js'

export async function getClinicController(req: Request, res: Response): Promise<Response> {
  const clinicId = getTenantClinicId(req.staffUser)
  const clinic = await clinicService.getClinic(clinicId)
  return sendSuccess(res, clinic)
}

export async function updateClinicController(req: Request, res: Response): Promise<Response> {
  const clinicId = getTenantClinicId(req.staffUser)
  const clinic = await clinicService.updateClinic(clinicId, req.body as UpdateClinicInput)
  return sendSuccess(res, clinic)
}
