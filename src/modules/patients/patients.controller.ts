import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import {
  createPatientSchema,
  matchPatientsSchema,
  mergePatientsSchema,
  searchPatientsSchema,
} from './patients.schemas.js'
import * as patientsService from './patients.service.js'

export async function searchPatientsHandler(req: Request, res: Response) {
  const input = searchPatientsSchema.parse(req.body ?? {})
  const result = await patientsService.searchPatients(
    req.clinicId!,
    input,
    req.staffUser!.permissions,
  )
  return sendSuccess(res, result)
}

export async function matchPatientsHandler(req: Request, res: Response) {
  const input = matchPatientsSchema.parse(req.body)
  const result = await patientsService.matchPatientsByPhone(
    req.clinicId!,
    input.phone,
    req.staffUser!.permissions,
  )
  return sendSuccess(res, result)
}

export async function createPatientHandler(req: Request, res: Response) {
  const input = createPatientSchema.parse(req.body)
  const result = await patientsService.createPatient(
    req.clinicId!,
    input,
    req.staffUser!.permissions,
    {
      staffUser: req.staffUser,
      ip: req.ip,
      requestId: req.requestId,
    },
  )
  return sendSuccess(res, result)
}

export async function mergePatientsHandler(req: Request, res: Response) {
  const input = mergePatientsSchema.parse(req.body)
  const result = await patientsService.mergePatients(
    req.clinicId!,
    input,
    req.staffUser!.permissions,
    {
      staffUser: req.staffUser,
      ip: req.ip,
      requestId: req.requestId,
    },
  )
  return sendSuccess(res, result)
}
