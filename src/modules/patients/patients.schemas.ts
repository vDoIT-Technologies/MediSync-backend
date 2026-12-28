import { z } from 'zod'

export const searchPatientsSchema = z.object({
  q: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
})

export const matchPatientsSchema = z.object({
  phone: z.string().trim().min(4, 'Phone number is required').max(20),
})

export const createPatientSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(150),
    phone: z.string().trim().min(10, 'Valid phone number is required').max(20),
    gender: z.enum(['male', 'female', 'other']),
    dob: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'DOB must be YYYY-MM-DD')
      .optional()
      .nullable(),
    ageYears: z.coerce.number().int().min(0).max(130).optional().nullable(),
    bloodGroup: z.string().trim().max(10).optional().nullable(),
    email: z.string().trim().email().optional().nullable().or(z.literal('')),
    allergies: z.array(z.string().trim().min(1)).optional().default([]),
    conditions: z.array(z.string().trim().min(1)).optional().default([]),
    force: z.boolean().optional().default(false),
  })
  .refine((data) => Boolean(data.dob) || data.ageYears !== undefined && data.ageYears !== null, {
    message: 'Either dob or ageYears is required',
    path: ['dob'],
  })

export const mergePatientsSchema = z.object({
  primaryPatientId: z.string().min(1),
  duplicatePatientId: z.string().min(1),
})

export type SearchPatientsInput = z.infer<typeof searchPatientsSchema>
export type CreatePatientInput = z.infer<typeof createPatientSchema>
export type MergePatientsInput = z.infer<typeof mergePatientsSchema>
