import { z } from 'zod'
import { createPatientSchema } from '../patients/patients.schemas.js'

export const listAppointmentsQuerySchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD')
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD')
    .optional(),
  doctorId: z.string().optional(),
})

export const createAppointmentSchema = z.object({
  doctorId: z.string().min(1),
  patientId: z.string().min(1),
  start: z.string().datetime({ offset: true }),
  type: z.enum(['clinic', 'video']),
  reason: z.string().trim().max(500).optional(),
})

export const patchAppointmentSchema = z
  .object({
    action: z.enum(['check_in', 'undo_check_in', 'no_show', 'cancel', 'reschedule']),
    start: z.string().datetime({ offset: true }).optional(),
  })
  .refine((data) => data.action !== 'reschedule' || Boolean(data.start), {
    message: 'start is required for reschedule',
    path: ['start'],
  })

export const walkInSchema = z
  .object({
    doctorId: z.string().min(1),
    patientId: z.string().min(1).optional(),
    newPatient: createPatientSchema.optional(),
  })
  .refine((data) => Boolean(data.patientId) || Boolean(data.newPatient), {
    message: 'Either patientId or newPatient is required',
    path: ['patientId'],
  })

export type ListAppointmentsQuery = z.infer<typeof listAppointmentsQuerySchema>
export type CreateAppointmentInput = z.infer<typeof createAppointmentSchema>
export type PatchAppointmentInput = z.infer<typeof patchAppointmentSchema>
export type WalkInInput = z.infer<typeof walkInSchema>
