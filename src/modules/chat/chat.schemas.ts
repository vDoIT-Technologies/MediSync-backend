import { z } from 'zod'

export const chatRequestSchema = z.object({
  conversationId: z.string().trim().min(1).max(100).optional(),
  message: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty')
    .max(500, 'Message must be at most 500 characters'),
})

export type ChatRequestInput = z.infer<typeof chatRequestSchema>

export type ChatAction =
  | {
      kind: 'BOOK'
      doctorId: string
      day: string
      start: string
      type: 'clinic' | 'video'
    }
  | {
      kind: 'JOIN_CALL'
      appointmentId: string
    }
  | {
      kind: 'MANAGE'
      appointmentId: string
    }

export interface ChatResponseDto {
  conversationId: string
  reply: string
  actions: ChatAction[]
}
