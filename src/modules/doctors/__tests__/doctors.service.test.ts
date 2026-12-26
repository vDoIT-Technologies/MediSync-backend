import type { Doctor, PrismaClient } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { toStaffUserDto } from '../../auth/auth.service.js'
import { buildDefaultWeek } from '../doctors.schemas.js'
import { createDoctorsService } from '../doctors.service.js'

function createFakeDoctorsPrisma(doctorLimit = 2) {
  const clinics = [{ id: 'cln_a', name: 'Clinic A', doctorLimit }]
  const users: Array<{
    id: string
    clinicId: string | null
    name: string
    email: string
    role: 'admin' | 'doctor'
    twoFactorEnabled: boolean
    status: 'active' | 'invited' | 'deactivated'
    inviteToken?: string | null
    inviteExpiresAt?: Date | null
  }> = []
  const doctors: Doctor[] = []
  const scheduleBlocks: Array<{ doctorId: string; weekday: number; start: string; end: string; mode: string; slotMinutes: number }> = []
  let seq = 0

  const models = {
    clinic: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        clinics.find((c) => c.id === where.id) ?? null,
    },
    user: {
      findUnique: async ({ where }: { where: { email?: string } }) =>
        users.find((u) => u.email === where.email) ?? null,
      create: async ({ data }: { data: (typeof users)[number] }) => {
        const u = { ...data, id: `usr_${++seq}` }
        users.push(u)
        return u
      },
    },
    doctor: {
      count: async ({ where }: { where: { clinicId: string; active: boolean } }) =>
        doctors.filter((d) => d.clinicId === where.clinicId && d.active === where.active).length,
      findMany: async ({ where }: { where: { clinicId: string } }) =>
        doctors.filter((d) => d.clinicId === where.clinicId),
      findUnique: async ({ where }: { where: { id?: string; userId?: string } }) =>
        doctors.find((d) =>
          where.id !== undefined ? d.id === where.id : d.userId === where.userId,
        ) ?? null,
      create: async ({ data }: { data: Omit<Doctor, 'id' | 'createdAt' | 'updatedAt' | 'council'> }) => {
        const row: Doctor = {
          id: `doc_${++seq}`,
          ...data,
          council: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
        doctors.push(row)
        return row
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<Doctor> }) => {
        const row = doctors.find((d) => d.id === where.id)!
        Object.assign(row, data)
        return row
      },
    },
    scheduleBlock: {
      createMany: async ({ data }: { data: typeof scheduleBlocks }) => {
        scheduleBlocks.push(...data)
        return { count: data.length }
      },
    },
  }

  const db = {
    ...models,
    $transaction: async <T>(fn: (tx: typeof models) => Promise<T>) => fn(models),
  }

  return { db: db as unknown as PrismaClient, doctors, users, scheduleBlocks }
}

describe('DoctorsService (BE-012)', () => {
  it('builds the default week (Mon–Sat 09–14/16–22, Sun 10–14 + video 17–21)', () => {
    const blocks = buildDefaultWeek(20)
    expect(blocks).toHaveLength(14)
    expect(blocks.filter((b) => b.weekday === 0)).toEqual([
      { weekday: 0, start: '10:00', end: '14:00', mode: 'both', slotMinutes: 20 },
      { weekday: 0, start: '17:00', end: '21:00', mode: 'video', slotMinutes: 20 },
    ])
    expect(blocks.filter((b) => b.weekday === 1)).toEqual([
      { weekday: 1, start: '09:00', end: '14:00', mode: 'both', slotMinutes: 20 },
      { weekday: 1, start: '16:00', end: '22:00', mode: 'both', slotMinutes: 20 },
    ])
  })

  it('creates doctors with isMe=true, invites by email, enforces 402 PLAN_LIMIT, and isolates clinics with 404', async () => {
    const { db, users, scheduleBlocks } = createFakeDoctorsPrisma(2)
    const sentInvites: Array<{ email: string; inviteUrl: string }> = []
    const service = createDoctorsService(db, {
      sendInviteEmail: async ({ email, inviteUrl }) => {
        sentInvites.push({ email, inviteUrl })
      },
    })

    // isMe=true links admin user
    const selfDoc = await service.createDoctor('cln_a', 'usr_admin', {
      name: 'Dr. Priya Admin',
      specialty: 'General Medicine',
      qualification: 'MBBS',
      registrationNo: 'KMC-1001',
      feeClinic: 50000,
      feeVideo: 40000,
      slotMinutes: 15,
      isMe: true,
    })
    expect(selfDoc.userId).toBe('usr_admin')
    expect(scheduleBlocks).toHaveLength(14)

    // Admin linked to a doctor gets visit.write and prescription.write
    const adminDto = toStaffUserDto({
      id: 'usr_admin',
      clinicId: 'cln_a',
      name: 'Dr. Priya Admin',
      email: 'admin@a.example',
      role: 'admin',
      twoFactorEnabled: true,
      status: 'active',
      doctor: { id: selfDoc.id },
    })
    expect(adminDto.permissions).toContain('visit.write')
    expect(adminDto.permissions).toContain('prescription.write')

    // Email invite creates invited doctor user with 48h token
    const invitedDoc = await service.createDoctor('cln_a', 'usr_admin', {
      name: 'Dr. Ananya Rao',
      specialty: 'Pediatrics',
      qualification: 'MD',
      registrationNo: 'KMC-2002',
      feeClinic: 60000,
      feeVideo: 50000,
      slotMinutes: 15,
      email: 'ananya@a.example',
    })
    expect(invitedDoc.userId).toBe(users[0]?.id)
    expect(users[0]?.status).toBe('invited')
    expect(users[0]?.inviteToken).toBeTruthy()
    expect(sentInvites).toHaveLength(1)

    // 3rd active doctor exceeds plan limit (2) -> 402 PLAN_LIMIT
    await expect(
      service.createDoctor('cln_a', 'usr_admin', {
        name: 'Dr. Extra',
        specialty: '',
        qualification: '',
        registrationNo: '',
        feeClinic: 50000,
        feeVideo: 40000,
        slotMinutes: 15,
      }),
    ).rejects.toMatchObject({ statusCode: 402, code: 'PLAN_LIMIT' })

    // Cross-clinic PATCH returns 404
    await expect(
      service.updateDoctor('cln_b', selfDoc.id, { name: 'Hacked' }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' })
  })
})
