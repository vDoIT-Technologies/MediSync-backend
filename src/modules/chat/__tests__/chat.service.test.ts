import { MockLanguageModelV3 } from 'ai/test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '../../../utils/error.js'
import { chatRequestSchema } from '../chat.schemas.js'
import {
  clearMemoryChatState,
  getPublicChatConfig,
  handlePatientChat,
  handlePublicChat,
} from '../chat.service.js'
import type { PublicClinicInfoResult } from '../chat.tools.js'

const CLINIC_A: PublicClinicInfoResult = {
  clinic: {
    id: 'cln_a',
    slug: 'sunrise',
    name: 'Sunrise Family Clinic',
    phone: '+918040000000',
    address: '12 Indiranagar',
    city: 'Bengaluru',
    about: 'Family medicine',
    letterheadNote: 'Mon-Sat 9-14',
    cancellationWindowHours: 4,
    refundPercentInsideWindow: 50,
    refundPercentOutsideWindow: 100,
  },
  doctors: [
    {
      id: 'doc_rao',
      name: 'Dr. Ananya Rao',
      specialty: 'General Physician',
      qualification: 'MBBS, MD',
      feeClinic: 50000,
      feeVideo: 40000,
      slotMinutes: 15,
      bio: '12 years exp',
    },
  ],
}

const CLINIC_B: PublicClinicInfoResult = {
  clinic: {
    id: 'cln_b',
    slug: 'moonlight',
    name: 'Moonlight Care',
    phone: '+918049999999',
    address: '99 Koramangala',
    city: 'Bengaluru',
    about: 'Ortho clinic',
  },
  doctors: [
    {
      id: 'doc_b',
      name: 'Dr. B',
      specialty: 'Orthopaedics',
      qualification: 'MBBS, MS',
      feeClinic: 80000,
      feeVideo: 60000,
      slotMinutes: 15,
    },
  ],
}

function makeTextMockModel(text: string) {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: 0 },
      },
      warnings: [],
    }),
  })
}

function makeFailingMockModel() {
  return new MockLanguageModelV3({
    doGenerate: async () => {
      throw new Error('Upstream 500')
    },
  })
}

describe('chat.service (patient chatbot)', () => {
  beforeEach(() => {
    clearMemoryChatState()
  })

  it('rejects messages longer than 500 characters', () => {
    const res = chatRequestSchema.safeParse({ message: 'a'.repeat(501) })
    expect(res.success).toBe(false)
  })

  it('returns CHAT_DISABLED (404) when chatbot is disabled', async () => {
    await expect(
      handlePublicChat('sunrise', { message: 'Hello' }, { enabled: false }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'CHAT_DISABLED' })

    const cfg = await getPublicChatConfig('sunrise', {
      enabled: false,
      getClinicBySlug: async () => CLINIC_A as never,
    })
    expect(cfg).toEqual({ enabled: false })
  })

  it('enforces daily clinic rate limit with RATE_LIMITED (429)', async () => {
    const deps = {
      enabled: true,
      dailyLimit: 2,
      modelFactory: () => makeTextMockModel('Welcome to Sunrise Family Clinic.'),
      toolsDeps: {
        getClinicBySlug: async () => CLINIC_A,
      },
    }

    await handlePublicChat('sunrise', { message: 'Hi' }, deps)
    await handlePublicChat('sunrise', { message: 'Timings?' }, deps)

    await expect(
      handlePublicChat('sunrise', { message: 'Fees?' }, deps),
    ).rejects.toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' })
  })

  it('returns CHAT_UNAVAILABLE (503) when the LLM provider fails', async () => {
    await expect(
      handlePublicChat(
        'sunrise',
        { message: 'Hello' },
        {
          enabled: true,
          modelFactory: () => makeFailingMockModel(),
          toolsDeps: { getClinicBySlug: async () => CLINIC_A },
        },
      ),
    ).rejects.toMatchObject({ statusCode: 503, code: 'CHAT_UNAVAILABLE' })
  })

  it('prevents reusing a conversationId across clinics (clinic A cannot read clinic B)', async () => {
    const first = await handlePublicChat(
      'sunrise',
      { message: 'Hi' },
      {
        enabled: true,
        modelFactory: () => makeTextMockModel('Hello from Sunrise'),
        toolsDeps: { getClinicBySlug: async () => CLINIC_A },
      },
    )

    await expect(
      handlePublicChat(
        'moonlight',
        { conversationId: first.conversationId, message: 'Continue?' },
        {
          enabled: true,
          modelFactory: () => makeTextMockModel('Hello from Moonlight'),
          toolsDeps: { getClinicBySlug: async () => CLINIC_B },
        },
      ),
    ).rejects.toBeInstanceOf(AppError)
  })

  it('prevents reusing a conversationId from another patient phone', async () => {
    const model = makeTextMockModel('Your appointments')
    const depsA = {
      enabled: true,
      modelFactory: () => model,
      toolsDeps: {
        getClinicBySlug: async () => CLINIC_A,
        appointmentsReader: {
          listByPhone: vi.fn(async () => []),
        },
      },
    }

    // Mock prisma.clinic.findUnique via spy if DB not running
    const { prisma } = await import('../../../config/db.js')
    const spy = vi
      .spyOn(prisma.clinic, 'findUnique')
      .mockResolvedValue({ id: 'cln_a', slug: 'sunrise', name: 'Sunrise Family Clinic' } as never)

    try {
      const first = await handlePatientChat('cln_a', '+919800000001', { message: 'Hi' }, depsA)
      await expect(
        handlePatientChat(
          'cln_a',
          '+919800000002',
          { conversationId: first.conversationId, message: 'Show my visits' },
          depsA,
        ),
      ).rejects.toMatchObject({ statusCode: 404 })
    } finally {
      spy.mockRestore()
    }
  })

  it('builds BOOK actions only from tool results and never from model text', async () => {
    // Model calls get_available_slots on step 1, then replies with text on step 2
    let step = 0
    const slotModel = new MockLanguageModelV3({
      doGenerate: async () => {
        step++
        if (step === 1) {
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'tc_1',
                toolName: 'get_available_slots',
                input: JSON.stringify({
                  doctorId: 'doc_rao',
                  day: '2026-12-29',
                  type: 'clinic',
                }),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 10, text: 10, reasoning: 0 },
            },
            warnings: [],
          }
        }
        return {
          content: [{ type: 'text', text: 'Dr. Ananya Rao is free at 09:00 AM.' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 10, text: 10, reasoning: 0 },
          },
          warnings: [],
        }
      },
    })

    const res = await handlePublicChat(
      'sunrise',
      { message: 'Is Dr. Rao free tomorrow morning?' },
      {
        enabled: true,
        modelFactory: () => slotModel,
        toolsDeps: {
          getClinicBySlug: async () => CLINIC_A,
          getSlots: async () => [
            { start: '2026-12-29T03:30:00.000Z', end: '2026-12-29T03:45:00.000Z', available: true },
          ],
        },
      },
    )

    expect(res.reply).toContain('09:00 AM')
    expect(res.actions).toEqual([
      {
        kind: 'BOOK',
        doctorId: 'doc_rao',
        day: '2026-12-29',
        start: '2026-12-29T03:30:00.000Z',
        type: 'clinic',
      },
    ])
  })

  it('scopes get_my_appointments strictly to the logged-in patient phone', async () => {
    const listByPhone = vi.fn(async (_clinicId: string, phone: string) =>
      phone === '+919800000001'
        ? [
            {
              id: 'appt_1',
              patientName: 'Meera',
              doctorName: 'Dr. Ananya Rao',
              specialty: 'General Physician',
              type: 'video' as const,
              status: 'booked',
              start: '2026-12-29T10:00:00.000Z',
              end: '2026-12-29T10:15:00.000Z',
              canJoinCall: true,
              canManage: true,
            },
          ]
        : [],
    )

    let step = 0
    const apptModel = new MockLanguageModelV3({
      doGenerate: async () => {
        step++
        if (step === 1) {
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'tc_2',
                toolName: 'get_my_appointments',
                input: JSON.stringify({}),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
            },
            warnings: [],
          }
        }
        return {
          content: [{ type: 'text', text: 'You have 1 upcoming video appointment.' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 8, text: 8, reasoning: 0 },
          },
          warnings: [],
        }
      },
    })

    const { prisma } = await import('../../../config/db.js')
    const spy = vi
      .spyOn(prisma.clinic, 'findUnique')
      .mockResolvedValue({ id: 'cln_a', slug: 'sunrise', name: 'Sunrise Family Clinic' } as never)

    try {
      const res = await handlePatientChat(
        'cln_a',
        '+919800000001',
        { message: 'My appointments?' },
        {
          enabled: true,
          modelFactory: () => apptModel,
          toolsDeps: {
            getClinicBySlug: async () => CLINIC_A,
            appointmentsReader: { listByPhone },
          },
        },
      )

      expect(listByPhone).toHaveBeenCalledWith('cln_a', '+919800000001')
      expect(res.actions).toEqual([
        { kind: 'JOIN_CALL', appointmentId: 'appt_1' },
        { kind: 'MANAGE', appointmentId: 'appt_1' },
      ])
    } finally {
      spy.mockRestore()
    }
  })
})
