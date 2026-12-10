import { PrismaClient } from '@prisma/client'
import { decryptField, encryptField, isEncryptedValue } from '../services/encryption.service.js'

const ENCRYPTED_FIELDS = new Set([
  'totpSecretEnc',
  'secretEnc',
  'allergiesEnc',
  'conditionsEnc',
  'complaintsEnc',
  'examinationEnc',
  'diagnosisEnc',
  'notesEnc',
])

function encryptDataFields(obj: unknown): void {
  if (!obj || typeof obj !== 'object') return
  if (Array.isArray(obj)) {
    obj.forEach(encryptDataFields)
    return
  }
  const record = obj as Record<string, unknown>
  for (const [key, value] of Object.entries(record)) {
    if (ENCRYPTED_FIELDS.has(key) && typeof value === 'string' && value.length > 0) {
      record[key] = encryptField(value)
    } else if (value && typeof value === 'object') {
      encryptDataFields(value)
    }
  }
}

function decryptResultFields(obj: unknown): void {
  if (!obj || typeof obj !== 'object') return
  if (Array.isArray(obj)) {
    obj.forEach(decryptResultFields)
    return
  }
  const record = obj as Record<string, unknown>
  for (const [key, value] of Object.entries(record)) {
    if (ENCRYPTED_FIELDS.has(key) && isEncryptedValue(value)) {
      record[key] = decryptField(value)
    } else if (value && typeof value === 'object' && !(value instanceof Date)) {
      decryptResultFields(value)
    }
  }
}

const basePrisma = new PrismaClient()

/**
 * Extended Prisma client with automatic AES-256-GCM envelope encryption
 * on write and decryption on read for all *_enc fields (BE-003).
 */
export const prisma = basePrisma.$extends({
  query: {
    $allModels: {
      async $allOperations({ args, query }) {
        if (args && typeof args === 'object') {
          const mutableArgs = args as Record<string, unknown>
          if (mutableArgs.data) {
            encryptDataFields(mutableArgs.data)
          }
        }
        const result = await query(args)
        decryptResultFields(result)
        return result
      },
    },
  },
})

export { basePrisma }
