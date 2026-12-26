import { z } from 'zod'

export const inviteStaffSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email(),
  role: z.enum(['receptionist', 'admin']),
})

export const updateStaffStatusSchema = z.object({
  status: z.enum(['active', 'deactivated']),
})

export type InviteStaffInput = z.infer<typeof inviteStaffSchema>
export type UpdateStaffStatusInput = z.infer<typeof updateStaffStatusSchema>
