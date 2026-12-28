import { describe, expect, it } from 'vitest'
import { MAX_FILE_SIZE_BYTES, presignFileSchema } from '../files.schemas.js'

describe('files.schemas (BE-057)', () => {
  it('accepts allowed medical document and image types under 20 MB', () => {
    const res = presignFileSchema.safeParse({
      name: 'lab-report.pdf',
      mime: 'application/pdf',
      size: 1024 * 500,
    })
    expect(res.success).toBe(true)
  })

  it('rejects SVG and HTML uploads for XSS/script safety', () => {
    expect(
      presignFileSchema.safeParse({ name: 'x.svg', mime: 'image/svg+xml', size: 1024 }).success,
    ).toBe(false)
    expect(
      presignFileSchema.safeParse({ name: 'x.html', mime: 'text/html', size: 1024 }).success,
    ).toBe(false)
  })

  it('rejects files larger than 20 MB', () => {
    const res = presignFileSchema.safeParse({
      name: 'huge.pdf',
      mime: 'application/pdf',
      size: MAX_FILE_SIZE_BYTES + 1,
    })
    expect(res.success).toBe(false)
  })
})
