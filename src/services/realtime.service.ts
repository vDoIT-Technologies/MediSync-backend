import type { Server as HttpServer } from 'node:http'
import { createAdapter } from '@socket.io/redis-adapter'
import { Server as SocketIOServer, type Socket } from 'socket.io'
import { prisma } from '../config/db.js'
import { env } from '../config/env.js'
import { logger } from '../config/logger.js'
import { createBullMQConnection, redis } from '../config/redis.js'
import { verifyCallAccessToken, verifyStaffAccessToken } from '../modules/auth/jwt.js'

export type RealtimeEvent =
  | { type: 'appointments.changed'; clinicId: string; appointmentId?: string }
  | { type: 'queue.changed'; clinicId: string; doctorId?: string }
  | { type: 'notifications.changed' }
  | { type: 'session.logout'; kind: 'staff' | 'patient' | 'all'; userId?: string }
  | { type: 'session.lock'; userId: string }

interface StaffSocketData {
  userId: string
  clinicId: string | null
  doctorId: string | null
  role: string
}

interface CallSocketData {
  role: 'doctor' | 'patient'
  appointmentId: string
  clinicId: string
  room: string
  subject: string
}

export interface CallSignalPayload {
  type: 'presence' | 'admit' | 'ready' | 'offer' | 'answer' | 'ice' | 'leave' | 'end'
  from?: 'doctor' | 'patient'
  state?: 'waiting' | 'in-call'
  n?: number
  sdp?: unknown
  candidate?: unknown
}

const ALLOWED_SIGNALS = new Set<CallSignalPayload['type']>([
  'presence',
  'admit',
  'ready',
  'offer',
  'answer',
  'ice',
  'leave',
  'end',
])

const WORKER_REALTIME_CHANNEL = 'medisync:worker:realtime'

let io: SocketIOServer | null = null
let adapterPubClient: ReturnType<typeof createBullMQConnection> | null = null
let adapterSubClient: ReturnType<typeof createBullMQConnection> | null = null

export async function attachRealtimeRedisAdapter(): Promise<void> {
  if (!io || adapterPubClient) return
  try {
    const pubClient = createBullMQConnection()
    const subClient = pubClient.duplicate()
    await Promise.all([pubClient.ping(), subClient.ping()])
    io.adapter(createAdapter(pubClient, subClient))

    // Bridge events published by BullMQ worker processes (where `io` is null)
    const workerSub = pubClient.duplicate()
    await workerSub.subscribe(WORKER_REALTIME_CHANNEL)
    workerSub.on('message', (channel, raw) => {
      if (channel !== WORKER_REALTIME_CHANNEL || !io) return
      try {
        const msg = JSON.parse(raw) as { room: string; event: RealtimeEvent }
        io.to(msg.room).emit(msg.event.type, msg.event)
      } catch (err) {
        logger.warn({ err }, 'Failed to parse worker realtime message')
      }
    })

    adapterPubClient = pubClient
    adapterSubClient = workerSub
    logger.info('Socket.IO Redis adapter attached')
  } catch (err) {
    logger.warn({ err }, 'Socket.IO Redis adapter not attached (continuing single-instance)')
  }
}

function publishWorkerEvent(room: string, event: RealtimeEvent): void {
  if (redis.status !== 'ready') return
  redis.publish(WORKER_REALTIME_CHANNEL, JSON.stringify({ room, event })).catch(() => undefined)
}

function extractSocketToken(socket: Socket): string | null {
  const authToken = (socket.handshake.auth as { token?: unknown } | undefined)?.token
  if (typeof authToken === 'string' && authToken.trim().length > 0) {
    return authToken.trim()
  }

  const header = socket.handshake.headers.authorization
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim()
    if (token.length > 0) return token
  }

  return null
}

/**
 * Initializes the Socket.IO server on the shared HTTP server.
 * Each authenticated staff socket joins `user:{id}`, `clinic:{id}` and `doctor:{id}` rooms.
 */
export function initRealtime(server: HttpServer): SocketIOServer {
  if (io) {
    return io
  }

  io = new SocketIOServer(server, {
    cors: {
      origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true,
    },
  })

  io.use(async (socket, next) => {
    try {
      const token = extractSocketToken(socket)
      if (!token) {
        next(new Error('UNAUTHENTICATED'))
        return
      }

      const payload = verifyStaffAccessToken(token)
      if (!payload) {
        next(new Error('UNAUTHENTICATED'))
        return
      }

      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        include: { doctor: { select: { id: true } } },
      })

      if (!user || user.status !== 'active') {
        next(new Error('UNAUTHENTICATED'))
        return
      }

      const data: StaffSocketData = {
        userId: user.id,
        clinicId: user.clinicId,
        doctorId: user.doctor?.id ?? null,
        role: user.role,
      }
      socket.data = data
      next()
    } catch (err) {
      logger.warn({ err }, 'Socket authentication error')
      next(new Error('UNAUTHENTICATED'))
    }
  })

  io.on('connection', (socket) => {
    const data = socket.data as StaffSocketData
    void socket.join(`user:${data.userId}`)
    if (data.clinicId) {
      void socket.join(`clinic:${data.clinicId}`)
    }
    if (data.doctorId) {
      void socket.join(`doctor:${data.doctorId}`)
    }
  })

  // Dedicated namespace for free P2P WebRTC signalling (doctor + patient).
  const callsNsp = io.of('/calls')
  callsNsp.use((socket, next) => {
    const rawToken =
      (socket.handshake.auth as { callToken?: unknown; token?: unknown } | undefined)?.callToken ??
      (socket.handshake.auth as { token?: unknown } | undefined)?.token
    const token = typeof rawToken === 'string' ? rawToken.trim() : ''
    if (!token) {
      next(new Error('UNAUTHENTICATED'))
      return
    }
    const payload = verifyCallAccessToken(token)
    if (!payload) {
      next(new Error('UNAUTHENTICATED'))
      return
    }
    const data: CallSocketData = {
      role: payload.role,
      appointmentId: payload.appointmentId,
      clinicId: payload.clinicId,
      room: payload.room,
      subject: payload.sub,
    }
    socket.data = data
    next()
  })

  callsNsp.on('connection', (socket) => {
    const data = socket.data as CallSocketData
    const room = `call:${data.room}`
    void socket.join(room)

    socket.on('call:signal', (signal: CallSignalPayload) => {
      if (!signal || typeof signal !== 'object' || !ALLOWED_SIGNALS.has(signal.type)) {
        return
      }
      // Enforce role boundaries on doctor-only signals and prevent spoofing `from`.
      if ((signal.type === 'admit' || signal.type === 'end') && data.role !== 'doctor') {
        return
      }
      const sanitized: CallSignalPayload = {
        ...signal,
        ...(signal.from !== undefined || signal.type === 'presence' || signal.type === 'ice' || signal.type === 'leave'
          ? { from: data.role }
          : {}),
      }
      socket.to(room).emit('call:signal', sanitized)
    })

    socket.on('disconnect', () => {
      socket.to(room).emit('call:signal', { type: 'leave', from: data.role })
    })
  })

  return io
}

export function emitCallSignal(roomName: string, signal: CallSignalPayload): void {
  if (!io) return
  io.of('/calls').to(`call:${roomName}`).emit('call:signal', signal)
}

export function emitToUser(userId: string, event: RealtimeEvent): void {
  const room = `user:${userId}`
  if (io) {
    io.to(room).emit(event.type, event)
    return
  }
  publishWorkerEvent(room, event)
}

export function emitToClinic(clinicId: string, event: RealtimeEvent): void {
  const room = `clinic:${clinicId}`
  if (io) {
    io.to(room).emit(event.type, event)
    return
  }
  publishWorkerEvent(room, event)
}

export function emitToDoctor(doctorId: string, event: RealtimeEvent): void {
  const room = `doctor:${doctorId}`
  if (io) {
    io.to(room).emit(event.type, event)
    return
  }
  publishWorkerEvent(room, event)
}

/**
 * Broadcasts `session.logout` to all open tabs for a user and closes their sockets shortly after
 * so the event flushes before disconnection.
 */
export function emitSessionLogout(
  userId: string,
  kind: 'staff' | 'patient' | 'all' = 'staff',
): void {
  if (!io) return
  const room = `user:${userId}`
  const payload: RealtimeEvent = { type: 'session.logout', kind, userId }
  io.to(room).emit('session.logout', payload)
  const server = io
  const timer = setTimeout(() => {
    server.in(room).disconnectSockets(true)
  }, 250)
  timer.unref()
}

export async function closeRealtime(): Promise<void> {
  if (adapterSubClient) {
    await adapterSubClient.quit().catch(() => undefined)
    adapterSubClient = null
  }
  if (adapterPubClient) {
    await adapterPubClient.quit().catch(() => undefined)
    adapterPubClient = null
  }
  if (!io) return
  const instance = io
  io = null
  await new Promise<void>((resolve) => {
    instance.close(() => resolve())
  })
}
