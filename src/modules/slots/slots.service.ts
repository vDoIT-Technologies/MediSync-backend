import { getDay } from 'date-fns'
import { fromZonedTime, toZonedTime } from 'date-fns-tz'
import { z } from 'zod'
import { prisma } from '../../config/db.js'
import { redis } from '../../config/redis.js'
import { AppError } from '../../utils/error.js'

const DEFAULT_TZ = 'Asia/Kolkata'
const CACHE_TTL_SEC = 60

export const slotsQuerySchema = z.object({
  doctorId: z.string().min(1, 'doctorId is required'),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'day must be YYYY-MM-DD'),
  type: z.enum(['clinic', 'video']).optional(),
  holdId: z.string().optional(),
})

export interface SlotDto {
  start: string
  end: string
  available: boolean
}

function parseHHmm(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

function formatHHmm(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function slotCacheKey(doctorId: string, day: string, type?: string): string {
  return `slots:${doctorId}:${day}:${type ?? 'all'}`
}

export async function invalidateSlotCache(doctorId: string, day?: string): Promise<void> {
  try {
    if (redis.status !== 'ready') return
    if (day) {
      await redis.del(
        slotCacheKey(doctorId, day, 'all'),
        slotCacheKey(doctorId, day, 'clinic'),
        slotCacheKey(doctorId, day, 'video'),
      )
      return
    }
    const keys = await redis.keys(`slots:${doctorId}:*`)
    if (keys.length > 0) {
      await redis.del(...keys)
    }
  } catch {
    // Non-fatal: cache invalidation failure should not break mutations
  }
}

export async function getAvailableSlots(params: {
  clinicId: string
  doctorId: string
  day: string
  type?: 'clinic' | 'video'
  holdId?: string
  now?: Date
}): Promise<SlotDto[]> {
  const { clinicId, doctorId, day, type, holdId, now = new Date() } = params

  const doctor = await prisma.doctor.findUnique({
    where: { id: doctorId },
    include: { clinic: { select: { timezone: true } } },
  })

  if (!doctor || doctor.clinicId !== clinicId || !doctor.active) {
    throw AppError.notFound('Doctor not found')
  }

  // Try Redis cache when no visitor-specific holdId is passed
  const cacheKey = slotCacheKey(doctorId, day, type)
  if (!holdId && redis.status === 'ready') {
    try {
      const cached = await redis.get(cacheKey)
      if (cached) {
        const parsed = JSON.parse(cached) as SlotDto[]
        return parsed.filter((s) => new Date(s.start) > now)
      }
    } catch {
      // Fall through to DB calculation
    }
  }

  const tz = doctor.clinic.timezone || DEFAULT_TZ

  // Check if doctor is on leave on this day
  const leave = await prisma.leave.findFirst({
    where: {
      doctorId,
      from: { lte: day },
      to: { gte: day },
    },
  })

  if (leave) {
    return []
  }

  // Determine weekday (0 = Sunday .. 6 = Saturday) in clinic timezone
  const noonUtc = fromZonedTime(`${day}T12:00:00`, tz)
  const weekday = getDay(toZonedTime(noonUtc, tz))

  const blocks = await prisma.scheduleBlock.findMany({
    where: {
      doctorId,
      weekday,
      ...(type ? { mode: { in: [type, 'both'] } } : {}),
    },
    orderBy: { start: 'asc' },
  })

  if (blocks.length === 0) {
    return []
  }

  const dayStartUtc = fromZonedTime(`${day}T00:00:00`, tz)
  const dayEndUtc = fromZonedTime(`${day}T23:59:59.999`, tz)

  const [activeAppointments, activeHolds] = await Promise.all([
    prisma.appointment.findMany({
      where: {
        doctorId,
        startAt: { gte: dayStartUtc, lte: dayEndUtc },
        status: {
          in: ['held', 'pending_payment', 'booked', 'checked_in', 'in_consultation'],
        },
        OR: [{ holdExpiresAt: null }, { holdExpiresAt: { gt: now } }],
      },
      select: { startAt: true, endAt: true },
    }),
    prisma.slotHold.findMany({
      where: {
        doctorId,
        startAt: { gte: dayStartUtc, lte: dayEndUtc },
        expiresAt: { gt: now },
        ...(holdId ? { id: { not: holdId } } : {}),
      },
      select: { startAt: true, endAt: true },
    }),
  ])

  const occupied = [...activeAppointments, ...activeHolds].map((o) => ({
    startMs: o.startAt.getTime(),
    endMs: o.endAt.getTime(),
  }))

  const allSlots: SlotDto[] = []
  const seenStart = new Set<number>()

  for (const block of blocks) {
    const startMin = parseHHmm(block.start)
    const endMin = parseHHmm(block.end)
    const step = block.slotMinutes

    for (let cursor = startMin; cursor + step <= endMin; cursor += step) {
      const slotStartUtc = fromZonedTime(`${day}T${formatHHmm(cursor)}:00`, tz)
      const slotEndUtc = fromZonedTime(`${day}T${formatHHmm(cursor + step)}:00`, tz)
      const startMs = slotStartUtc.getTime()
      const endMs = slotEndUtc.getTime()

      if (seenStart.has(startMs)) continue
      seenStart.add(startMs)

      const isOccupied = occupied.some((o) => startMs < o.endMs && endMs > o.startMs)
      allSlots.push({
        start: slotStartUtc.toISOString(),
        end: slotEndUtc.toISOString(),
        available: !isOccupied,
      })
    }
  }

  allSlots.sort((a, b) => a.start.localeCompare(b.start))

  if (!holdId && redis.status === 'ready') {
    try {
      await redis.set(cacheKey, JSON.stringify(allSlots), 'EX', CACHE_TTL_SEC)
    } catch {
      // Ignore cache write errors
    }
  }

  return allSlots.filter((s) => new Date(s.start) > now)
}
