import { Queue, Worker, type JobsOptions, type Processor } from 'bullmq'
import { logger } from '../config/logger.js'
import { createBullMQConnection } from '../config/redis.js'
import { captureException } from '../config/sentry.js'

export const QUEUE_NAMES = {
  NOTIFICATIONS: 'notifications',
  REMINDERS: 'reminders',
  PDF: 'pdf',
  WEBHOOKS: 'webhooks',
  AUDIT: 'audit',
} as const

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES]

export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2000,
  },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
}

export interface NotificationJobData {
  clinicId?: string
  template: string
  channels: Array<'whatsapp' | 'email' | 'sms'>
  recipientType: 'patient' | 'staff'
  recipientId: string
  vars?: Record<string, string | number | boolean>
}

export interface ReminderJobData {
  clinicId: string
  appointmentId: string
  patientId: string
  doctorId: string
  reminderType: '24h' | '2h' | 'custom'
  scheduledFor: string
}

export interface PdfJobData {
  clinicId: string
  documentType: 'prescription' | 'receipt'
  resourceId: string
}

export interface WebhookJobData {
  clinicId?: string
  provider: 'razorpay' | 'livekit' | 'whatsapp'
  event: string
  deliveryId: string
  payload: Record<string, unknown>
}

export interface AuditJobData {
  clinicId?: string
  actorId?: string
  actorPhone?: string
  actorRole?: string
  action: string
  resourceType: string
  resourceId?: string
  patientId?: string
  requestId?: string
  ip?: string
}

export interface QueuePayloadMap {
  [QUEUE_NAMES.NOTIFICATIONS]: NotificationJobData
  [QUEUE_NAMES.REMINDERS]: ReminderJobData
  [QUEUE_NAMES.PDF]: PdfJobData
  [QUEUE_NAMES.WEBHOOKS]: WebhookJobData
  [QUEUE_NAMES.AUDIT]: AuditJobData
}

const queueRegistry = new Map<QueueName, Queue>()

export function getQueue<K extends QueueName>(name: K): Queue<QueuePayloadMap[K]> {
  const existing = queueRegistry.get(name)
  if (existing) {
    return existing as Queue<QueuePayloadMap[K]>
  }

  const queue = new Queue<QueuePayloadMap[K]>(name, {
    connection: createBullMQConnection(),
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  })
  queueRegistry.set(name, queue)
  return queue
}

export const getNotificationsQueue = () => getQueue(QUEUE_NAMES.NOTIFICATIONS)
export const getRemindersQueue = () => getQueue(QUEUE_NAMES.REMINDERS)
export const getPdfQueue = () => getQueue(QUEUE_NAMES.PDF)
export const getWebhooksQueue = () => getQueue(QUEUE_NAMES.WEBHOOKS)
export const getAuditQueue = () => getQueue(QUEUE_NAMES.AUDIT)

export async function enqueueNotification(data: NotificationJobData, opts?: JobsOptions) {
  return getNotificationsQueue().add(`notification:${data.template}`, data, opts)
}

export function buildReminderJobId(
  appointmentId: string,
  reminderType: ReminderJobData['reminderType'],
): string {
  return `reminder:${appointmentId}:${reminderType}`
}

export async function scheduleReminder(data: ReminderJobData, delayMs: number, opts?: JobsOptions) {
  const safeDelay = Math.max(0, Math.floor(delayMs))
  const jobId = opts?.jobId ?? buildReminderJobId(data.appointmentId, data.reminderType)
  return getRemindersQueue().add(`reminder:${data.reminderType}`, data, {
    ...opts,
    delay: safeDelay,
    jobId,
  })
}

export async function cancelReminder(
  appointmentId: string,
  reminderType: ReminderJobData['reminderType'],
): Promise<boolean> {
  const jobId = buildReminderJobId(appointmentId, reminderType)
  const job = await getRemindersQueue().getJob(jobId)
  if (!job) return false
  await job.remove()
  return true
}

export async function enqueuePdf(data: PdfJobData, opts?: JobsOptions) {
  return getPdfQueue().add(`pdf:${data.documentType}`, data, opts)
}

export async function enqueueWebhook(data: WebhookJobData, opts?: JobsOptions) {
  return getWebhooksQueue().add(`webhook:${data.provider}:${data.event}`, data, {
    jobId: opts?.jobId ?? `${data.provider}:${data.deliveryId}`,
    ...opts,
  })
}

export async function enqueueAudit(data: AuditJobData, opts?: JobsOptions) {
  return getAuditQueue().add(`audit:${data.action}`, data, opts)
}

export type QueueProcessorMap = {
  [K in QueueName]?: Processor<QueuePayloadMap[K]>
}

export function createQueueWorkers(processors: QueueProcessorMap = {}): Worker[] {
  const queueNames = Object.values(QUEUE_NAMES)

  return queueNames.map((queueName) => {
    const processor: Processor =
      (processors[queueName] as Processor | undefined) ??
      (async (job) => {
        logger.debug(
          { queue: queueName, jobId: job.id, jobName: job.name },
          'Processed job with default handler',
        )
      })

    const worker = new Worker(queueName, processor, {
      connection: createBullMQConnection(),
      concurrency: queueName === QUEUE_NAMES.AUDIT ? 10 : 5,
    })

    worker.on('completed', (job) => {
      logger.info({ queue: queueName, jobId: job.id, jobName: job.name }, 'BullMQ job completed')
    })

    worker.on('failed', (job, err) => {
      logger.error(
        { err, queue: queueName, jobId: job?.id, jobName: job?.name },
        'BullMQ job failed',
      )
      captureException(err, { queue: queueName, jobId: job?.id })
    })

    worker.on('error', (err) => {
      logger.error({ err, queue: queueName }, 'BullMQ worker error')
      captureException(err, { queue: queueName })
    })

    return worker
  })
}

export async function closeAllQueues(): Promise<void> {
  await Promise.all(
    Array.from(queueRegistry.values()).map((queue) => queue.close().catch(() => undefined)),
  )
  queueRegistry.clear()
}
