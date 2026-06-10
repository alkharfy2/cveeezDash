import { S3Client } from '@aws-sdk/client-s3';

/**
 * Cloudflare R2 Storage Client (Server-side only)
 * يستخدم S3-compatible API
 */

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID?.trim();
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID?.trim();
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY?.trim();

if (typeof window === 'undefined' && (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY)) {
  console.warn('Missing R2 environment variables - file uploads will not work');
}

// إنشاء R2 Client باستخدام S3 SDK
export const r2Client = new S3Client({
  region: 'auto',
  endpoint: (process.env.R2_S3_ENDPOINT || `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`).trim(),
  credentials: {
    accessKeyId: R2_ACCESS_KEY_ID || '',
    secretAccessKey: R2_SECRET_ACCESS_KEY || '',
  },
});

// اسم الـ Bucket
export const R2_BUCKET = (process.env.R2_BUCKET_NAME || 'cveeez-files').trim();

// Public URL للوصول المباشر للملفات
export const R2_PUBLIC_URL = (process.env.NEXT_PUBLIC_R2_PUBLIC_URL || '').trim();

// المجلدات المستخدمة في النظام
export const STORAGE_FOLDERS = {
  OLD_CV: 'old_cv',
  CERTIFICATES: 'certificates',
  IMAGES: 'images',
  PAYMENT_1: 'payment_1',
  PAYMENT_2: 'payment_2',
  DELIVERY: 'delivery',
  CV: 'cv',
  COMMENTS: 'comments',
} as const;

export type StorageFolder = typeof STORAGE_FOLDERS[keyof typeof STORAGE_FOLDERS];
