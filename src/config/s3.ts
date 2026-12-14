import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3'
import { env } from './env.js'

const hasExplicitCredentials = Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY)

export const s3Client = new S3Client({
  region: env.AWS_REGION,
  ...(hasExplicitCredentials
    ? {
        credentials: {
          accessKeyId: env.AWS_ACCESS_KEY_ID as string,
          secretAccessKey: env.AWS_SECRET_ACCESS_KEY as string,
        },
      }
    : {}),
})

export type DependencyCheckStatus = 'ok' | 'error' | 'skipped'

/**
 * Checks S3 bucket reachability via HeadBucket.
 * In non-production without explicit AWS credentials, reports 'skipped' so local
 * dev readiness checks still pass with Docker Postgres + Redis alone.
 */
export async function checkS3Health(timeoutMs = 3000): Promise<DependencyCheckStatus> {
  if (!hasExplicitCredentials && env.NODE_ENV !== 'production') {
    return 'skipped'
  }

  try {
    await s3Client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }), {
      abortSignal: AbortSignal.timeout(timeoutMs),
    })
    return 'ok'
  } catch {
    return 'error'
  }
}
