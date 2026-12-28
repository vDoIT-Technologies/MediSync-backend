import { z } from 'zod'

export const ALLOWED_FILE_MIMES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/heic',
  'image/webp',
] as const

export const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024 // 20 MB

export const presignFileSchema = z.object({
  name: z.string().trim().min(1, 'File name is required').max(255),
  mime: z
    .string()
    .trim()
    .toLowerCase()
    .refine((val): val is (typeof ALLOWED_FILE_MIMES)[number] =>
      (ALLOWED_FILE_MIMES as readonly string[]).includes(val),
    {
      message: 'Unsupported file type. Allowed: pdf, jpeg, png, heic, webp',
    }),
  size: z
    .number()
    .int()
    .positive('File size must be positive')
    .max(MAX_FILE_SIZE_BYTES, 'File size must not exceed 20 MB'),
})

export type PresignFileInput = z.infer<typeof presignFileSchema>
