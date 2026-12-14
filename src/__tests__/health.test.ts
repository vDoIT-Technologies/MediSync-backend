import { PassThrough } from 'node:stream'
import { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { createApp } from '../app.js'

async function invokeApp(
  app: ReturnType<typeof createApp>,
  method: string,
  url: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const socket = new PassThrough()
  const req = new IncomingMessage(socket as never)
  req.method = method
  req.url = url

  const res = new ServerResponse(req)
  const chunks: Buffer[] = []
  const origWrite = res.write.bind(res)
  const origEnd = res.end.bind(res)

  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    return origWrite(chunk as never, ...(rest as []))
  }) as typeof res.write

  return new Promise((resolve, reject) => {
    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      }
      const result = origEnd(chunk as never, ...(rest as []))
      const raw = Buffer.concat(chunks).toString('utf8')
      try {
        resolve({
          status: res.statusCode,
          body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
        })
      } catch (err) {
        reject(err)
      }
      return result
    }) as typeof res.end

    app(req, res)
  })
}

describe('GET /api/health and /api/ready (BE-005)', () => {
  it('returns 200 ok with version from GET /api/health', async () => {
    const app = createApp()
    const res = await invokeApp(app, 'GET', '/api/health')

    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.status).toBe('ok')
    expect(res.body.service).toBe('medisync-api')
    expect(typeof res.body.version).toBe('string')
  })

  it('returns 200 when Postgres, Redis, and S3 probes are ok', async () => {
    const app = createApp({
      probes: {
        checkPostgres: async () => true,
        checkRedis: async () => true,
        checkS3: async () => 'ok',
      },
    })

    const res = await invokeApp(app, 'GET', '/api/ready')

    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.status).toBe('ok')
    expect(res.body.checks).toEqual({
      postgres: 'ok',
      redis: 'ok',
      s3: 'ok',
    })
  })

  it('returns 503 when S3, Postgres, or Redis probe fails', async () => {
    const app = createApp({
      probes: {
        checkPostgres: async () => true,
        checkRedis: async () => true,
        checkS3: async () => 'error',
      },
    })

    const res = await invokeApp(app, 'GET', '/api/ready')

    expect(res.status).toBe(503)
    expect(res.body.ok).toBe(false)
    expect(res.body.status).toBe('degraded')
    expect(res.body.checks).toEqual({
      postgres: 'ok',
      redis: 'ok',
      s3: 'error',
    })
  })
})
