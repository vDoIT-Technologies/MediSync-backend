import { z } from 'zod'

export const INDIAN_PHONE_REGEX = /^\+91[6-9]\d{9}$/

export const patientOtpSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(INDIAN_PHONE_REGEX, 'Enter a valid 10-digit Indian mobile number (+91...)'),
  clinicSlug: z.string().trim().min(1),
})

export const patientVerifyOtpSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(INDIAN_PHONE_REGEX, 'Enter a valid 10-digit Indian mobile number (+91...)'),
  clinicSlug: z.string().trim().min(1),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code'),
})

export type PatientOtpInput = z.infer<typeof patientOtpSchema>
export type PatientVerifyOtpInput = z.infer<typeof patientVerifyOtpSchema>
