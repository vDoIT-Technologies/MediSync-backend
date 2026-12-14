import { describe, expect, it } from 'vitest'
import {
  buildOtpAuthUri,
  generateBackupCodes,
  generateTotpCode,
  generateTotpSecret,
  normalizeBackupCode,
  verifyTotpCode,
} from '../totp.js'

describe('TOTP & backup code helpers (BE-006)', () => {
  it('generates and verifies 6-digit TOTP codes within a +/- 30s window', () => {
    const secret = generateTotpSecret()
    const now = 1_796_990_000_000
    const code = generateTotpCode(secret, now)

    expect(code).toMatch(/^\d{6}$/)
    expect(verifyTotpCode(secret, code, now)).toBe(true)
    expect(verifyTotpCode(secret, code, now + 25_000)).toBe(true)
    expect(verifyTotpCode(secret, code, now + 120_000)).toBe(false)
    expect(verifyTotpCode(secret, '000000', now)).toBe(
      code === '000000' || generateTotpCode(secret, now - 30_000) === '000000',
    )
  })

  it('builds a valid otpauth:// URI', () => {
    const uri = buildOtpAuthUri('doctor@sunrise.example', 'JBSWY3DPEHPK3PXP')
    expect(uri).toBe(
      'otpauth://totp/MediSync:doctor%40sunrise.example?secret=JBSWY3DPEHPK3PXP&issuer=MediSync',
    )
  })

  it('generates 10 unique backup codes and normalizes formatting', () => {
    const codes = generateBackupCodes(10)
    expect(codes).toHaveLength(10)
    expect(new Set(codes).size).toBe(10)
    expect(normalizeBackupCode('ab12-cd34')).toBe('AB12CD34')
  })
})
