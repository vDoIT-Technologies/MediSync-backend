import 'dotenv/config'
import { z } from 'zod'

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_URL: z.string().url().default('http://localhost:5173'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),

  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://medisync:medisync_dev@localhost:5432/medisync?schema=public'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  // 32-byte hex or base64 master key for AES-256-GCM envelope encryption
  ENCRYPTION_MASTER_KEY: z
    .string()
    .min(32)
    .default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),

  JWT_ACCESS_SECRET: z.string().min(16).default('dev-access-secret-change-in-production'),
  JWT_REFRESH_SECRET: z.string().min(16).default('dev-refresh-secret-change-in-production'),
  JWT_ACCESS_TTL_MIN: z.coerce.number().int().positive().default(15),
  JWT_REFRESH_TTL_HOURS: z.coerce.number().int().positive().default(12),

  // AWS S3
  AWS_REGION: z.string().default('ap-south-1'),
  S3_BUCKET: z.string().default('medisync-dev-files'),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),

  // LiveKit (optional; defaults to free P2P WebRTC + Socket.IO signalling)
  LIVEKIT_URL: z.string().default('ws://localhost:7880'),
  LIVEKIT_API_KEY: z.string().default('devkey'),
  LIVEKIT_API_SECRET: z.string().default('secret'),

  // Optional TURN relay for strict NAT/firewall traversal (comma-separated URLs)
  TURN_URLS: z.string().optional(),
  TURN_USERNAME: z.string().optional(),
  TURN_CREDENTIAL: z.string().optional(),

  // Razorpay
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),

  // Sentry
  SENTRY_DSN: z.string().optional(),

  // Logging
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  // Patient Chatbot (AI)
  CHATBOT_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  LLM_API_KEY: z.string().optional().transform((v) => (v?.trim() ? v.trim() : undefined)),
  LLM_PROVIDER: z
    .string()
    .optional()
    .transform((v) => (v?.trim() ? v.trim() : undefined))
    .pipe(z.enum(['openai', 'gemini', 'anthropic', 'xai']).optional()),
  LLM_MODEL: z.string().optional().transform((v) => (v?.trim() ? v.trim() : undefined)),
  CHAT_DAILY_LIMIT_PER_CLINIC: z.coerce.number().int().positive().default(500),
})
.superRefine((data, ctx) => {
  if (!data.CHATBOT_ENABLED) return

  if (!data.LLM_API_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['LLM_API_KEY'],
      message: 'LLM_API_KEY is required when CHATBOT_ENABLED=true',
    })
    return
  }

  if (!data.LLM_PROVIDER) {
    const key = data.LLM_API_KEY
    const detected =
      key.startsWith('sk-ant-') ||
      key.startsWith('xai-') ||
      key.startsWith('AIza') ||
      key.startsWith('AQ.') ||
      key.startsWith('sk-')
    if (!detected) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['LLM_PROVIDER'],
        message:
          'Could not detect provider from LLM_API_KEY prefix. Please set LLM_PROVIDER (openai | gemini | anthropic | xai).',
      })
    }
  }
})

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors)
  process.exit(1)
}

export const env = parsed.data
