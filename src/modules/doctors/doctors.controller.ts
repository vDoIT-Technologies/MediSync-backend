import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import { getTenantClinicId } from '../../utils/tenancy.js'
import type { CreateDoctorInput, UpdateDoctorInput } from './doctors.schemas.js'
import { doctorsService } from './doctors.service.js'

export async function listDoctorsController(req: Request, res: Response): Promise<Response> {
  const clinicId = getTenantClinicId(req.staffUser)
  const doctors = await doctorsService.listDoctors(clinicId)
  return sendSuccess(res, doctors)
}

export async function createDoctorController(req: Request, res: Response): Promise<Response> {
  const clinicId = getTenantClinicId(req.staffUser)
  const doctor = await doctorsService.createDoctor(
    clinicId,
    req.staffUser!.id,
    req.body as CreateDoctorInput,
  )
  return sendSuccess(res, doctor, 201)
}

export async function updateDoctorController(req: Request, res: Response): Promise<Response> {
  const clinicId = getTenantClinicId(req.staffUser)
  const doctor = await doctorsService.updateDoctor(
    clinicId,
    String(req.params.id ?? ''),
    req.body as UpdateDoctorInput,
  )
  return sendSuccess(res, doctor)
}
