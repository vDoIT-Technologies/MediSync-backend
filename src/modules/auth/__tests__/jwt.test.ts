import { describe, expect, it } from 'vitest'
import { signStaffAccessToken, verifyStaffAccessToken } from '../jwt.js'

describe('Staff JWT helpers (BE-006)', () => {
  it('signs and verifies a staff access token', () => {
    const token = signStaffAccessToken({
      userId: 'usr_admin',
      clinicId: 'cln_sunrise',
      role: 'admin',
      ttlMinutes: 15,
    })

    const payload = verifyStaffAccessToken(token)
    expect(payload).not.toBeNull()
    expect(payload?.sub).toBe('usr_admin')
    expect(payload?.clinicId).toBe('cln_sunrise')
    expect(payload?.role).toBe('admin')
    expect(payload?.type).toBe('staff')
  })

  it('rejects tampered or expired tokens', () => {
    const token = signStaffAccessToken({
      userId: 'usr_admin',
      clinicId: 'cln_sunrise',
      role: 'admin',
      ttlMinutes: 15,
    })
    const lastChar = token[token.length - 1]
    const tampered = `${token.slice(0, -1)}${lastChar === 'X' ? 'Y' : 'X'}`
    expect(verifyStaffAccessToken(tampered)).toBeNull()

    const expired = signStaffAccessToken({
      userId: 'usr_admin',
      clinicId: 'cln_sunrise',
      role: 'admin',
      ttlMinutes: -1,
    })
    expect(verifyStaffAccessToken(expired)).toBeNull()
  })
})
