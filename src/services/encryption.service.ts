import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { env } from '../config/env.js'

const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12
const VERSION_PREFIX = 'v1'

function getMasterKey(): Buffer {
  const raw = env.ENCRYPTION_MASTER_KEY.trim()
  // Support 64-char hex or base64 or raw 32-byte UTF-8
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex')
  }
  const b64 = Buffer.from(raw, 'base64')
  if (b64.length === 32) {
    return b64
  }
  return Buffer.from(raw.padEnd(32, '0').slice(0, 32), 'utf8')
}

function aesGcmEncrypt(key: Buffer, plaintext: Buffer): string {
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv(ALGORITHM, key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const authTag = cipher.getAuthTag()
  return `${iv.toString('base64')}.${authTag.toString('base64')}.${ciphertext.toString('base64')}`
}

function aesGcmDecrypt(key: Buffer, payload: string): Buffer {
  const parts = payload.split('.')
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted payload format')
  }
  const [ivB64, tagB64, dataB64] = parts as [string, string, string]
  const iv = Buffer.from(ivB64, 'base64')
  const authTag = Buffer.from(tagB64, 'base64')
  const ciphertext = Buffer.from(dataB64, 'base64')
  const decipher = createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

/**
 * Envelope encryption (AES-256-GCM):
 * Generates a fresh 256-bit Data Encryption Key (DEK) per value,
 * encrypts the plaintext with the DEK, and wraps the DEK with the Master Key.
 * Format: v1:<wrappedDek>:<encryptedData>
 */
export function encryptField(plaintext: string): string {
  if (plaintext.startsWith(`${VERSION_PREFIX}:`)) {
    return plaintext
  }
  const masterKey = getMasterKey()
  const dek = randomBytes(32)
  const wrappedDek = aesGcmEncrypt(masterKey, dek)
  const encryptedData = aesGcmEncrypt(dek, Buffer.from(plaintext, 'utf8'))
  return `${VERSION_PREFIX}:${wrappedDek}:${encryptedData}`
}

export function decryptField(ciphertext: string): string {
  if (!ciphertext.startsWith(`${VERSION_PREFIX}:`)) {
    return ciphertext
  }
  const [, wrappedDek, encryptedData] = ciphertext.split(':')
  if (!wrappedDek || !encryptedData) {
    throw new Error('Malformed envelope ciphertext')
  }
  const masterKey = getMasterKey()
  const dek = aesGcmDecrypt(masterKey, wrappedDek)
  const plaintext = aesGcmDecrypt(dek, encryptedData)
  return plaintext.toString('utf8')
}

export function isEncryptedValue(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(`${VERSION_PREFIX}:`)
}
