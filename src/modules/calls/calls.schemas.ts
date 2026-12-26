import { z } from 'zod'
import { env } from '../../config/env.js'

export interface IceServerConfig {
  urls: string | string[]
  username?: string
  credential?: string
}

export const FREE_STUN_SERVERS: IceServerConfig[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
]

/**
 * Returns free public Google STUN servers plus any optional TURN servers configured via env
 * (e.g. self-hosted coturn or a free-tier TURN relay for strict symmetric NATs).
 */
export function buildIceServers(): IceServerConfig[] {
  const servers: IceServerConfig[] = [...FREE_STUN_SERVERS]
  if (env.TURN_URLS && env.TURN_URLS.trim().length > 0) {
    const urls = env.TURN_URLS.split(',')
      .map((u) => u.trim())
      .filter(Boolean)
    if (urls.length > 0) {
      servers.push({
        urls,
        ...(env.TURN_USERNAME ? { username: env.TURN_USERNAME } : {}),
        ...(env.TURN_CREDENTIAL ? { credential: env.TURN_CREDENTIAL } : {}),
      })
    }
  }
  return servers
}

export const endCallSchema = z.object({
  reason: z.enum(['completed', 'switched_to_phone', 'failed']).default('completed'),
})

export const callStatsSchema = z.object({
  rttMs: z.number().int().min(0).max(60_000),
  reconnects: z.number().int().min(0).max(1000),
  ok: z.boolean(),
})

export type EndCallInput = z.infer<typeof endCallSchema>
export type CallStatsInput = z.infer<typeof callStatsSchema>
