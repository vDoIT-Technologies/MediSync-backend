import type { ConsultMode, Doctor } from '@prisma/client'
import { z } from 'zod'

export const DOCTOR_COLORS = ['#0f766e', '#7c3aed', '#c2410c', '#1d4ed8', '#be185d'] as const

export interface DoctorDto {
  id: string
  clinicId: string
  userId: string | null
  name: string
  specialty: string
  qualification: string
  registrationNo: string
  feeClinic: number
  feeVideo: number
  slotMinutes: number
  bio: string | null
  signatureFileId: string | null
  active: boolean
  color: string
}

export const createDoctorSchema = z.object({
  name: z.string().trim().min(1).max(120),
  specialty: z.string().trim().max(120).default(''),
  qualification: z.string().trim().max(160).default(''),
  registrationNo: z.string().trim().max(80).default(''),
  feeClinic: z.number().int().min(0).default(50000),
  feeVideo: z.number().int().min(0).default(40000),
  slotMinutes: z.number().int().min(5).max(120).default(15),
  bio: z.string().trim().max(1000).nullable().optional(),
  signatureFileId: z.string().trim().nullable().optional(),
  color: z.string().trim().max(20).optional(),
  colour: z.string().trim().max(20).optional(),
  email: z.string().trim().email().optional(),
  invite: z.boolean().optional(),
  isMe: z.boolean().optional(),
})

export const updateDoctorSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  specialty: z.string().trim().max(120).optional(),
  qualification: z.string().trim().max(160).optional(),
  registrationNo: z.string().trim().max(80).optional(),
  feeClinic: z.number().int().min(0).optional(),
  feeVideo: z.number().int().min(0).optional(),
  slotMinutes: z.number().int().min(5).max(120).optional(),
  bio: z.string().trim().max(1000).nullable().optional(),
  signatureFileId: z.string().trim().nullable().optional(),
  color: z.string().trim().max(20).optional(),
  colour: z.string().trim().max(20).optional(),
  active: z.boolean().optional(),
})

export type CreateDoctorInput = z.infer<typeof createDoctorSchema>
export type UpdateDoctorInput = z.infer<typeof updateDoctorSchema>

export function toDoctorDto(d: Doctor): DoctorDto {
  return {
    id: d.id,
    clinicId: d.clinicId,
    userId: d.userId,
    name: d.name,
    specialty: d.specialty,
    qualification: d.qualification,
    registrationNo: d.registrationNo,
    feeClinic: d.feeClinic,
    feeVideo: d.feeVideo,
    slotMinutes: d.slotMinutes,
    bio: d.bio,
    signatureFileId: d.signatureFileId,
    active: d.active,
    color: d.color,
  }
}

export interface DefaultScheduleBlock {
  weekday: number
  start: string
  end: string
  mode: ConsultMode
  slotMinutes: number
}

/**
 * Default weekly schedule for newly added doctors (BE-012):
 * Mon–Sat: 09:00–14:00 & 16:00–22:00 (both)
 * Sun: 10:00–14:00 (both), 17:00–21:00 (video)
 */
export function buildDefaultWeek(slotMinutes = 15): DefaultScheduleBlock[] {
  const blocks: DefaultScheduleBlock[] = [
    { weekday: 0, start: '10:00', end: '14:00', mode: 'both', slotMinutes },
    { weekday: 0, start: '17:00', end: '21:00', mode: 'video', slotMinutes },
  ]
  for (let weekday = 1; weekday <= 6; weekday++) {
    blocks.push(
      { weekday, start: '09:00', end: '14:00', mode: 'both', slotMinutes },
      { weekday, start: '16:00', end: '22:00', mode: 'both', slotMinutes },
    )
  }
  return blocks
}
