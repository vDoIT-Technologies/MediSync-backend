import { describe, expect, it } from 'vitest'
import { decryptField, encryptField, isEncryptedValue } from '../encryption.service.js'

describe('encryption.service (AES-256-GCM envelope)', () => {
  it('encrypts and decrypts clinical text round-trip', () => {
    const plaintext = JSON.stringify(['Penicillin', 'Sulfa drugs'])
    const encrypted = encryptField(plaintext)

    expect(encrypted).not.toBe(plaintext)
    expect(encrypted.startsWith('v1:')).toBe(true)
    expect(isEncryptedValue(encrypted)).toBe(true)
    expect(decryptField(encrypted)).toBe(plaintext)
  })

  it('produces different ciphertexts for identical plaintexts (unique DEK + IV)', () => {
    const plaintext = 'Acute viral fever'
    const a = encryptField(plaintext)
    const b = encryptField(plaintext)

    expect(a).not.toBe(b)
    expect(decryptField(a)).toBe(plaintext)
    expect(decryptField(b)).toBe(plaintext)
  })

  it('does not double-encrypt already encrypted payloads', () => {
    const encrypted = encryptField('Hypertension')
    expect(encryptField(encrypted)).toBe(encrypted)
  })
})
