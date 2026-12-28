import { Router } from 'express'
import { requirePatientAuth } from '../../middlewares/auth.middleware.js'
import { createRateLimiter } from '../../middlewares/rateLimit.middleware.js'
import {
  getPublicChatConfigHandler,
  patientChatHandler,
  publicChatHandler,
} from './chat.controller.js'

const chatIpRateLimit = createRateLimiter(
  [
    {
      name: 'chat:ip',
      windowMs: 60_000,
      max: 20,
      key: (req) => req.ip ?? 'unknown',
    },
  ],
  'RATE_LIMITED',
)

export const publicChatRouter = Router()
publicChatRouter.get('/:slug/chat/config', getPublicChatConfigHandler)
publicChatRouter.post('/:slug/chat', chatIpRateLimit, publicChatHandler)

export const patientChatRouter = Router()
patientChatRouter.post('/chat', requirePatientAuth, chatIpRateLimit, patientChatHandler)
