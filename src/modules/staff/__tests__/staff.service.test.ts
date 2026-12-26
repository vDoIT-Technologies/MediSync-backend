import type { PrismaClient, Role, UserStatus } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { createStaffService } from '../staff.service.js'

function createFakeStaffPrisma() {
  const clinics = [{ id: 'cln_a', name: 'Clinic A', doctorLimit: 2 }]
  const doctors = [{ id: 'doc_1', clinicId: 'cln_a', active: true }]
  const users: Array<{
    id: string
    clinicId: string | null
    name: string
    email: string
    role: Role
    twoFactorEnabled: boolean
    status: UserStatus
    inviteToken?: string | null
    inviteExpiresAt?: Date | null
    doctor: { id: string; active: boolean } | null
  }> = [
    {
      id: 'usr_admin',
      clinicId: 'cln_a',
      name: 'Priya',
      email: 'admin@a.example',
      role: 'admin',
      twoFactorEnabled: true,
      status: 'active',
      doctor: null,
    },
    {
      id: 'usr_doc',
      clinicId: 'cln_a',
      name: 'Dr. Rao',
      email: 'rao@a.example',
      role: 'doctor',
      twoFactorEnabled: true,
      status: 'active',
      doctor: doctors[0]!,
    },
  ]
  let seq = 0

  const models = {
    clinic: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        clinics.find((c) => c.id === where.id) ?? null,
    },
    doctor: {
      count: async ({ where }: { where: { clinicId: string; active: boolean } }) =>
        doctors.filter((d) => d.clinicId === where.clinicId && d.active === where.active).length,
      update: async ({ where, data }: { where: { id: string }; data: { active: boolean } }) => {
        const d = doctors.find((x) => x.id === where.id)!
        d.active = data.active
        return d
      },
    },
    user: {
      findMany: async ({ where }: { where: { clinicId: string } }) =>
        users.filter((u) => u.clinicId === where.clinicId),
      findUnique: async ({ where }: { where: { id?: string; email?: string } }) =>
        users.find((u) =>
          where.id !== undefined ? u.id === where.id : u.email === where.email,
        ) ?? null,
      create: async ({ data }: { data: Omit<(typeof users)[number], 'id' | 'doctor'> }) => {
        const u = { ...data, id: `usr_${++seq}`, doctor: null }
        users.push(u)
        return u
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<(typeof users)[number]> }) => {
        const u = users.find((x) => x.id === where.id)!
        Object.assign(u, data)
        return u
      },
    },
  }

  const db = {
    ...models,
    $transaction: async <T>(fn: (tx: typeof models) => Promise<T>) => fn(models),
  }

  return { db: db as unknown as PrismaClient, users, doctors }
}

describe('StaffService (BE-012)', () => {
  it('invites staff, blocks self-deactivation, revokes sessions and hides doctor on deactivation', async () => {
    const { db, doctors } = createFakeStaffPrisma()
    const revoked: string[] = []
    const invites: Array<{ email: string; role: string }> = []
    const service = createStaffService(db, {
      revokeAllSessions: async (userId) => {
        revoked.push(userId)
        return 1
      },
      sendInviteEmail: async ({ email, role }) => {
        invites.push({ email, role })
      },
    })

    const invited = await service.inviteStaff('cln_a', {
      name: 'New Reception',
      email: 'front@a.example',
      role: 'receptionist',
    })
    expect(invited.status).toBe('invited')
    expect(invites).toEqual([{ email: 'front@a.example', role: 'receptionist' }])

    // Cannot deactivate yourself
    await expect(
      service.updateStaffStatus('cln_a', 'usr_admin', 'usr_admin', { status: 'deactivated' }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION' })

    // Deactivating doctor revokes all sessions & hides doctor
    const deactivated = await service.updateStaffStatus('cln_a', 'usr_admin', 'usr_doc', {
      status: 'deactivated',
    })
    expect(deactivated.status).toBe('deactivated')
    expect(revoked).toEqual(['usr_doc'])
    expect(doctors[0]?.active).toBe(false)

    // Cross-clinic staff PATCH returns 404
    await expect(
      service.updateStaffStatus('cln_b', 'usr_other', 'usr_doc', { status: 'active' }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' })
  })
})
