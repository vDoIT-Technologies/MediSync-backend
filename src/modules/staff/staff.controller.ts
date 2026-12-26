import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import { getTenantClinicId } from '../../utils/tenancy.js'
import type { InviteStaffInput, UpdateStaffStatusInput } from './staff.schemas.js'
import { staffService } from './staff.service.js'

export async function listStaffController(req: Request, res: Response): Promise<Response> {
  const clinicId = getTenantClinicId(req.staffUser)
  const staff = await staffService.listStaff(clinicId)
  return sendSuccess(res, staff)
}

export async function inviteStaffController(req: Request, res: Response): Promise<Response> {
  const clinicId = getTenantClinicId(req.staffUser)
  const user = await staffService.inviteStaff(clinicId, req.body as InviteStaffInput)
  return sendSuccess(res, user, 201)
}

export async function updateStaffStatusController(req: Request, res: Response): Promise<Response> {
  const clinicId = getTenantClinicId(req.staffUser)
  const user = await staffService.updateStaffStatus(
    clinicId,
    req.staffUser!.id,
    String(req.params.id ?? ''),
    req.body as UpdateStaffStatusInput,
  )
  return sendSuccess(res, user)
}
