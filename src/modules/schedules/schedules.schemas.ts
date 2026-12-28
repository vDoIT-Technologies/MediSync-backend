import { z } from 'zod'

const hhmmRegex = /^([01]\d|2[0-3]):[0-5]\d$/
const dateRegex = /^\d{4}-\d{2}-\d{2}$/

export const scheduleBlockInputSchema = z.object({
  id: z.string().optional(),
  weekday: z.number().int().min(0).max(6),
  start: z.string().regex(hhmmRegex, 'Start time must be HH:mm'),
  end: z.string().regex(hhmmRegex, 'End time must be HH:mm'),
  mode: z.enum(['clinic', 'video', 'both']),
  slotMinutes: z.number().int().min(5).max(120),
})

export const updateScheduleSchema = z.object({
  blocks: z.array(scheduleBlockInputSchema),
})

export const createLeaveSchema = z.object({
  from: z.string().regex(dateRegex, 'from must be YYYY-MM-DD'),
  to: z.string().regex(dateRegex, 'to must be YYYY-MM-DD'),
  reason: z.string().trim().max(300).optional(),
  preview: z.boolean().optional().default(false),
})

export type ScheduleBlockInput = z.infer<typeof scheduleBlockInputSchema>
export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>
export type CreateLeaveInput = z.infer<typeof createLeaveSchema>
