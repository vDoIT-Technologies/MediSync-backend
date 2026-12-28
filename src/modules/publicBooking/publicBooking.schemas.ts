import { z } from 'zod'

export const createHoldSchema = z.object({
  doctorId: z.string().min(1),
  start: z.string().datetime({ offset: true }),
  type: z.enum(['clinic', 'video']),
  previousHoldId: z.string().optional(),
})

export const createPatientBookingSchema = z
  .object({
    holdId: z.string().min(1),
    patientId: z.string().min(1).optional(),
    newPatient: z
      .object({
        name: z.string().trim().min(1).max(150),
        dob: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, 'DOB must be YYYY-MM-DD')
          .optional()
          .nullable(),
        gender: z.enum(['male', 'female', 'other']),
        email: z.string().trim().email().optional().nullable().or(z.literal('')),
      })
      .optional(),
    consent: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((data) => Boolean(data.patientId) || Boolean(data.newPatient), {
    message: 'Either patientId or newPatient is required',
    path: ['patientId'],
  })

export type CreateHoldInput = z.infer<typeof createHoldSchema>
export type CreatePatientBookingInput = z.infer<typeof createPatientBookingSchema>
