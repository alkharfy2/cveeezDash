import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import type { SanadBlobStore } from './blob-store';

export class SanadStorageMisconfigured extends Error {
  constructor() {
    super('Sanad private storage is misconfigured');
    this.name = 'SanadStorageMisconfigured';
  }
}

export function privateR2Store(env: Record<string, string | undefined> = process.env): SanadBlobStore {
  const value = (name: string) => env[name]?.trim() ?? '';
  const bucket = value('SANAD_R2_BUCKET');
  const accessKeyId = value('SANAD_R2_ACCESS_KEY_ID') || value('R2_ACCESS_KEY_ID');
  const secretAccessKey = value('SANAD_R2_SECRET_ACCESS_KEY') || value('R2_SECRET_ACCESS_KEY');
  const endpoint = value('SANAD_R2_S3_ENDPOINT') || value('R2_S3_ENDPOINT')
    || (value('R2_ACCOUNT_ID') ? `https://${value('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com` : '');
  if (!bucket || bucket.toLowerCase() === 'cveeez-files'
    || bucket.toLowerCase() === value('R2_BUCKET_NAME').toLowerCase()
    || bucket.toLowerCase() === (process.env.R2_BUCKET_NAME?.trim().toLowerCase() ?? '')
    || !accessKeyId || !secretAccessKey || !endpoint) throw new SanadStorageMisconfigured();
  try {
    const url = new URL(endpoint);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error();
  } catch {
    throw new SanadStorageMisconfigured();
  }
  const client = new S3Client({
    endpoint, region: 'auto', forcePathStyle: true, maxAttempts: 1,
    credentials: { accessKeyId, secretAccessKey },
  });
  return {
    async put(key, bytes, contentType) {
      await client.send(new PutObjectCommand({
        Bucket: bucket, Key: key, Body: bytes, ContentType: contentType, CacheControl: 'private, no-store',
      }));
    },
    async get(key) {
      try {
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (!result.Body) return null;
        return { bytes: await result.Body.transformToByteArray(), contentType: result.ContentType ?? 'application/octet-stream' };
      } catch (error) {
        if (error instanceof Error && (error.name === 'NoSuchKey'
          || (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404)) return null;
        throw error;
      }
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}
