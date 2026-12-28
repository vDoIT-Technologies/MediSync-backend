import { Router } from 'express'
import { requireStaffOrPatientAuth } from '../../middlewares/auth.middleware.js'
import { getFileUrlHandler, getPublicFileHandler, presignHandler } from './files.controller.js'

export const filesRouter = Router()

filesRouter.post('/presign', requireStaffOrPatientAuth, presignHandler)
filesRouter.get('/:fileId/url', requireStaffOrPatientAuth, getFileUrlHandler)

export const publicFilesRouter = Router()
publicFilesRouter.get('/:fileId', getPublicFileHandler)
