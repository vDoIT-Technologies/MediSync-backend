import { describe, expect, it } from 'vitest'
import { createLeaveSchema, updateScheduleSchema } from '../schedules.schemas.js'

describe('schedules.schemas (BE-013)', () => {
  it('validates valid weekly schedule blocks', () => {
    const res = updateScheduleSchema.safeParse({
      blocks: [
        { weekday: 1, start: '09:00', end: '14:00', mode: 'both', slotMinutes: 15 },
        { weekday: 1, start: '16:00', end: '20:00', mode: 'video', slotMinutes: 20 },
      ],
    })
    expect(res.success).toBe(true)
  })

  it('rejects invalid HH:mm or weekday > 6', () => {
    const res = updateScheduleSchema.safeParse({
      blocks: [{ weekday: 7, start: '9:00', end: '14:00', mode: 'both', slotMinutes: 15 }],
    })
    expect(res.success).toBe(false)
  })

  it('validates leave preview payload', () => {
    const res = createLeaveSchema.safeParse({
      from: '2026-12-28',
      to: '2026-12-29',
      reason: 'Conference',
      preview: true,
    })
    expect(res.success).toBe(true)
  })
})
