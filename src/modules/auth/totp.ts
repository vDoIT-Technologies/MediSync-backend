import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const BACKUP_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function generateTotpSecret(byteLength = 20): string {
  const bytes = randomBytes(byteLength)
  let bits = 0
  let value = 0
  let output = ''

  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }

  return output
}

function decodeBase32(input: string): Buffer {
  const normalized = input.replace(/[\s=-]+/g, '').toUpperCase()
  let bits = 0
  let value = 0
  const bytes: number[] = []

  for (const char of normalized) {
    const idx = BASE32_ALPHABET.indexOf(char)
    if (idx === -1) {
      throw new Error('Invalid Base32 TOTP secret')
    }
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }

  return Buffer.from(bytes)
}

export function generateTotpCode(secret: string, timestampMs = Date.now(), stepSec = 30): string {
  const key = decodeBase32(secret)
  const counter = Math.floor(timestampMs / 1000 / stepSec)
  const counterBuf = Buffer.alloc(8)
  counterBuf.writeBigUInt64BE(BigInt(counter))

  const hmac = createHmac('sha1', key).update(counterBuf).digest()
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff)

  return String(binary % 1_000_000).padStart(6, '0')
}

export function verifyTotpCode(
  secret: string,
  code: string,
  timestampMs = Date.now(),
  windowSteps = 1,
): boolean {
  const cleanCode = code.replace(/\s+/g, '')
  if (!/^\d{6}$/.test(cleanCode)) {
    return false
  }

  const codeBuf = Buffer.from(cleanCode, 'utf8')
  for (let offset = -windowSteps; offset <= windowSteps; offset++) {
    const candidate = generateTotpCode(secret, timestampMs + offset * 30_000)
    const candidateBuf = Buffer.from(candidate, 'utf8')
    if (timingSafeEqual(codeBuf, candidateBuf)) {
      return true
    }
  }

  return false
}

export function buildOtpAuthUri(email: string, secret: string, issuer = 'MediSync'): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`
}

export function normalizeBackupCode(code: string): string {
  return code.replace(/[\s-]+/g, '').toUpperCase()
}

export function generateBackupCodes(count = 10, length = 8): string[] {
  const codes: string[] = []
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(length)
    let code = ''
    for (let j = 0; j < length; j++) {
      const idx = (bytes[j] ?? 0) % BACKUP_CODE_ALPHABET.length
      code += BACKUP_CODE_ALPHABET[idx]
    }
    codes.push(code)
  }
  return codes
}
