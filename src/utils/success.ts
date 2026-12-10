import type { Response } from 'express'

export function sendSuccess<T>(res: Response, data: T, statusCode = 200): Response {
  return res.status(statusCode).json(data)
}

export function sendCreated<T>(res: Response, data: T): Response {
  return res.status(201).json(data)
}

export function sendNoContent(res: Response): Response {
  return res.status(204).send()
}
