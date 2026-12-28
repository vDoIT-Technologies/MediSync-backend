import type { Request, Response } from 'express'
import { sendSuccess } from '../../utils/success.js'
import { chatRequestSchema } from './chat.schemas.js'
import * as chatService from './chat.service.js'

export async function getPublicChatConfigHandler(req: Request, res: Response) {
  const slug = String(req.params.slug ?? '')
  const result = await chatService.getPublicChatConfig(slug)
  return sendSuccess(res, result)
}

export async function publicChatHandler(req: Request, res: Response) {
  const slug = String(req.params.slug ?? '')
  const input = chatRequestSchema.parse(req.body)
  const result = await chatService.handlePublicChat(slug, input)
  return sendSuccess(res, result)
}

export async function patientChatHandler(req: Request, res: Response) {
  const input = chatRequestSchema.parse(req.body)
  const result = await chatService.handlePatientChat(
    req.patientSession!.clinicId,
    req.patientSession!.phone,
    input,
  )
  return sendSuccess(res, result)
}
