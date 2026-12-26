import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import { getTenantClinicId } from '../../utils/tenancy.js'
import { auditService } from './audit.service.js'

export async function listPatientAuditLogsController(
  req: Request,
  res: Response,
): Promise<Response> {
  const clinicId = getTenantClinicId(req.staffUser)
  const patientId = String(req.params.patientId ?? '')
  const rawLimit = req.query.limit
  const limit = typeof rawLimit === 'string' && rawLimit.length > 0 ? Number(rawLimit) : undefined
  const cursor = typeof req.query.cursor === 'string' && req.query.cursor.length > 0 ? req.query.cursor : undefined

  const result = await auditService.listPatientAuditLogs({
    clinicId,
    patientId,
    limit: Number.isFinite(limit) ? limit : undefined,
    cursor,
  })

  return sendSuccess(res, result)
}
