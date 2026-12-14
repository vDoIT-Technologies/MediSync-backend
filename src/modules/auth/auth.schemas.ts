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

export type LoginInput = z.infer<typeof loginSchema>
export type TwoFactorChallengeInput = z.infer<typeof twoFactorChallengeSchema>
export type TwoFactorVerifyInput = z.infer<typeof twoFactorVerifySchema>
