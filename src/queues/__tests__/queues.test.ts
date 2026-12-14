import { describe, expect, it } from 'vitest'
import { DEFAULT_JOB_OPTIONS, QUEUE_NAMES, buildReminderJobId } from '../index.js'

describe('BullMQ queue configuration (BE-005)', () => {
  it('defines all five required queue names', () => {
    expect(Object.values(QUEUE_NAMES)).toEqual([
      'notifications',
      'reminders',
      'pdf',
      'webhooks',
      'audit',
    ])
  })

  it('uses retry with exponential backoff defaults', () => {
    expect(DEFAULT_JOB_OPTIONS.attempts).toBe(3)
    expect(DEFAULT_JOB_OPTIONS.backoff).toEqual({
      type: 'exponential',
      delay: 2000,
    })
  })

  it('builds deterministic reminder job IDs for delayed scheduling and cancellation', () => {
    expect(buildReminderJobId('apt_123', '24h')).toBe('reminder:apt_123:24h')
    expect(buildReminderJobId('apt_123', '2h')).toBe('reminder:apt_123:2h')
  })
})
