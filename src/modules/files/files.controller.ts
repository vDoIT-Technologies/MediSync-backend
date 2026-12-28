import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import { presignFileSchema } from './files.schemas.js'
import * as filesService from './files.service.js'

export async function presignHandler(req: Request, res: Response) {
  const input = presignFileSchema.parse(req.body)
  const clinicId = req.clinicId!
  const result = await filesService.createPresignedUpload(clinicId, input)
  return sendSuccess(res, result)
}

export async function getFileUrlHandler(req: Request, res: Response) {
  const fileId = String(req.params.fileId ?? '')
  const result = await filesService.getSignedDownloadUrl(
    fileId,
    {
      staffUser: req.staffUser,
      patientSession: req.patientSession,
    },
    {
      staffUser: req.staffUser,
      patientSession: req.patientSession,
      ip: req.ip,
      requestId: req.requestId,
    },
  )
  return sendSuccess(res, result)
}

export async function getPublicFileHandler(req: Request, res: Response) {
  const fileId = String(req.params.fileId ?? '')
  const file = await filesService.getPublicFileStream(fileId)
  res.setHeader('Content-Type', file.mime)
  res.setHeader('Cache-Control', 'public, max-age=3600')
  if (file.body) {
    file.body.pipe(res)
    return
  }
  // Local dev fallback when S3 credentials are not configured
  return res.status(200).send(Buffer.alloc(0))
}
