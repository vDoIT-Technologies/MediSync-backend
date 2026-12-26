import { z } from 'zod'

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
})

export const twoFactorChallengeSchema = z.object({
  challengeId: z.string().trim().min(1),
})

export const twoFactorVerifySchema = z.object({
  challengeId: z.string().trim().min(1),
  code: z.string().trim().min(1),
})

export const unlockSchema = z.object({
  password: z.string().min(1),
})

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email(),
})

export const passwordPolicySchema = z
  .string()
  .min(10, 'At least 10 characters')
  .regex(/[A-Z]/, 'Add an uppercase letter')
  .regex(/[0-9]/, 'Add a number')

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(1),
  password: passwordPolicySchema,
})

export const signupSchema = z.object({
  clinicName: z.string().trim().min(2).max(120),
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  password: passwordPolicySchema,
  phone: z.string().trim().optional(),
  city: z.string().trim().optional(),
})

export const acceptInviteSchema = z.object({
  password: passwordPolicySchema,
})

export type LoginInput = z.infer<typeof loginSchema>
export type TwoFactorChallengeInput = z.infer<typeof twoFactorChallengeSchema>
export type TwoFactorVerifyInput = z.infer<typeof twoFactorVerifySchema>
export type UnlockInput = z.infer<typeof unlockSchema>
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>
export type SignupInput = z.infer<typeof signupSchema>
export type AcceptInviteInput = z.infer<typeof acceptInviteSchema>
