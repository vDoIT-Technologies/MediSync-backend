import { createHash, randomUUID } from 'node:crypto'
import { generateText, stepCountIs, type LanguageModel, type ModelMessage } from 'ai'
import { formatInTimeZone } from 'date-fns-tz'
import { prisma } from '../../config/db.js'
import { env } from '../../config/env.js'
import { logger } from '../../config/logger.js'
import { redis } from '../../config/redis.js'
import { getChatLanguageModel } from '../../features/ai/model.js'
import { AppError } from '../../utils/error.js'
import { getPublicClinicBySlug } from '../publicBooking/publicBooking.service.js'
import type { ChatAction, ChatRequestInput, ChatResponseDto } from './chat.schemas.js'
import { buildChatTools, type ChatToolsDeps } from './chat.tools.js'

const CONVERSATION_TTL_SEC = 30 * 60 // 30 minutes
const MAX_HISTORY_MESSAGES = 16
const MODEL_TIMEOUT_MS = 20_000

interface StoredConversation {
  clinicId: string
  sessionKey: string
  messages: ModelMessage[]
}

const memoryConversations = new Map<string, { data: StoredConversation; expiresAt: number }>()
const memoryDailyCounts = new Map<string, number>()

export function clearMemoryChatState(): void {
  memoryConversations.clear()
  memoryDailyCounts.clear()
}

function buildSessionKey(patientPhone?: string): string {
  if (!patientPhone) return 'public'
  const hash = createHash('sha256').update(patientPhone).digest('hex').slice(0, 16)
  return `patient:${hash}`
}

function conversationKey(conversationId: string): string {
  return `chat:conv:${conversationId}`
}

async function loadConversation(
  conversationId: string,
  clinicId: string,
  sessionKey: string,
): Promise<ModelMessage[]> {
  const key = conversationKey(conversationId)

  let stored: StoredConversation | null = null
  if (redis.status === 'ready') {
    try {
      const raw = await redis.get(key)
      if (raw) {
        stored = JSON.parse(raw) as StoredConversation
      }
    } catch {
      // Fall back to memory
    }
  } else {
    const entry = memoryConversations.get(key)
    if (entry && entry.expiresAt > Date.now()) {
      stored = entry.data
    }
  }

  if (!stored) {
    return []
  }

  // Enforce strict clinic + login session isolation on conversationId
  if (stored.clinicId !== clinicId || stored.sessionKey !== sessionKey) {
    throw AppError.notFound('Conversation not found', 'NOT_FOUND')
  }

  return stored.messages
}

async function saveConversation(
  conversationId: string,
  clinicId: string,
  sessionKey: string,
  messages: ModelMessage[],
): Promise<void> {
  const key = conversationKey(conversationId)
  const payload: StoredConversation = {
    clinicId,
    sessionKey,
    messages: messages.slice(-MAX_HISTORY_MESSAGES),
  }

  if (redis.status === 'ready') {
    try {
      await redis.set(key, JSON.stringify(payload), 'EX', CONVERSATION_TTL_SEC)
      return
    } catch {
      // Fall back to memory
    }
  }

  memoryConversations.set(key, {
    data: payload,
    expiresAt: Date.now() + CONVERSATION_TTL_SEC * 1000,
  })
}

async function enforceDailyClinicLimit(clinicId: string, limit: number): Promise<void> {
  const day = formatInTimeZone(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd')
  const key = `chat:daily:${clinicId}:${day}`

  if (redis.status === 'ready') {
    try {
      const count = await redis.incr(key)
      if (count === 1) {
        await redis.expire(key, 25 * 3600)
      }
      if (count > limit) {
        throw AppError.tooManyRequests(
          'Daily chat limit reached for this clinic. Please try again tomorrow.',
          'RATE_LIMITED',
        )
      }
      return
    } catch (err) {
      if (err instanceof AppError) throw err
      // Fall through to memory
    }
  }

  const next = (memoryDailyCounts.get(key) ?? 0) + 1
  memoryDailyCounts.set(key, next)
  if (next > limit) {
    throw AppError.tooManyRequests(
      'Daily chat limit reached for this clinic. Please try again tomorrow.',
      'RATE_LIMITED',
    )
  }
}

function buildSystemPrompt(clinicName: string, isAuthenticatedPatient: boolean): string {
  const todayIst = formatInTimeZone(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd')
  return [
    `You are the helpful patient assistant for ${clinicName} on MediSync.`,
    `Today's date in India (Asia/Kolkata) is ${todayIst}.`,
    'Rules you MUST follow:',
    '- Answer ONLY about this clinic using the provided tools. Never guess fees, timings, doctor details, or available slots.',
    '- Never provide medical diagnosis, medicine recommendations, dosage, or treatment advice.',
    '- If the user describes symptoms or asks for medical advice, politely advise booking a consultation with a doctor at the clinic.',
    '- If the user describes a medical emergency (such as chest pain, trouble breathing, severe bleeding, stroke signs, or unconsciousness), immediately advise them to call 112 or go to the nearest hospital emergency room.',
    '- Reply in the same language the patient uses.',
    '- You cannot book, cancel, reschedule, or process payments directly. Guide the patient and let the UI action buttons open the appropriate screen.',
    isAuthenticatedPatient
      ? '- You may call get_my_appointments to check this patient family account appointments.'
      : '- This visitor is not logged in; only share public clinic info, doctors, and available slots.',
  ].join('\n')
}

function dedupeActions(actions: ChatAction[]): ChatAction[] {
  const seen = new Set<string>()
  const out: ChatAction[] = []
  for (const a of actions) {
    const key =
      a.kind === 'BOOK'
        ? `BOOK:${a.doctorId}:${a.start}:${a.type}`
        : `${a.kind}:${a.appointmentId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(a)
  }
  return out.slice(0, 6)
}

export interface ChatServiceDeps {
  enabled?: boolean
  dailyLimit?: number
  modelFactory?: () => LanguageModel
  toolsDeps?: ChatToolsDeps
}

export async function getPublicChatConfig(
  slug: string,
  deps?: { enabled?: boolean; getClinicBySlug?: typeof getPublicClinicBySlug },
): Promise<{ enabled: boolean }> {
  const enabled = deps?.enabled ?? env.CHATBOT_ENABLED
  const getClinic = deps?.getClinicBySlug ?? getPublicClinicBySlug
  await getClinic(slug)
  return { enabled }
}

export async function handlePublicChat(
  slug: string,
  input: ChatRequestInput,
  deps?: ChatServiceDeps,
): Promise<ChatResponseDto> {
  const enabled = deps?.enabled ?? env.CHATBOT_ENABLED
  if (!enabled) {
    throw AppError.notFound('Chatbot is disabled', 'CHAT_DISABLED')
  }

  const getClinic = deps?.toolsDeps?.getClinicBySlug ?? getPublicClinicBySlug
  const clinicData = await getClinic(slug)

  return runChatTurn({
    clinicId: clinicData.clinic.id,
    clinicName: clinicData.clinic.name,
    slug,
    input,
    deps,
  })
}

export async function handlePatientChat(
  clinicId: string,
  patientPhone: string,
  input: ChatRequestInput,
  deps?: ChatServiceDeps,
): Promise<ChatResponseDto> {
  const enabled = deps?.enabled ?? env.CHATBOT_ENABLED
  if (!enabled) {
    throw AppError.notFound('Chatbot is disabled', 'CHAT_DISABLED')
  }

  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { id: true, slug: true, name: true },
  })
  if (!clinic) {
    throw AppError.notFound('Clinic not found')
  }

  return runChatTurn({
    clinicId: clinic.id,
    clinicName: clinic.name,
    slug: clinic.slug,
    patientPhone,
    input,
    deps,
  })
}

async function runChatTurn(params: {
  clinicId: string
  clinicName: string
  slug: string
  patientPhone?: string
  input: ChatRequestInput
  deps?: ChatServiceDeps
}): Promise<ChatResponseDto> {
  const limit = params.deps?.dailyLimit ?? env.CHAT_DAILY_LIMIT_PER_CLINIC
  await enforceDailyClinicLimit(params.clinicId, limit)

  const sessionKey = buildSessionKey(params.patientPhone)
  const conversationId = params.input.conversationId ?? `conv_${randomUUID().replace(/-/g, '')}`

  const history = params.input.conversationId
    ? await loadConversation(conversationId, params.clinicId, sessionKey)
    : []

  const { tools, getCollectedActions } = buildChatTools({
    clinicId: params.clinicId,
    slug: params.slug,
    patientPhone: params.patientPhone,
    deps: params.deps?.toolsDeps,
  })

  const model = params.deps?.modelFactory
    ? params.deps.modelFactory()
    : getChatLanguageModel().model

  const nextUserMsg: ModelMessage = { role: 'user', content: params.input.message }
  const messages: ModelMessage[] = [...history, nextUserMsg]

  let replyText = ''
  try {
    const result = await generateText({
      model,
      system: buildSystemPrompt(params.clinicName, Boolean(params.patientPhone)),
      messages,
      tools,
      stopWhen: stepCountIs(4),
      timeout: MODEL_TIMEOUT_MS,
      temperature: 0.2,
    })
    replyText = result.text.trim()
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : 'LLM error', clinicId: params.clinicId },
      'Chat LLM provider call failed',
    )
    throw new AppError(503, 'CHAT_UNAVAILABLE', 'Assistant is temporarily unavailable. Please try again.')
  }

  if (!replyText) {
    replyText = 'Please let me know how I can help you with clinic timings, doctors, or booking.'
  }

  const assistantMsg: ModelMessage = { role: 'assistant', content: replyText }
  await saveConversation(conversationId, params.clinicId, sessionKey, [...messages, assistantMsg])

  return {
    conversationId,
    reply: replyText,
    actions: dedupeActions(getCollectedActions()),
  }
}
