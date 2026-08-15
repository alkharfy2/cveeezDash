/**
 * Server half of the direct-to-Storage import pipeline: read the staged object
 * back with the Admin SDK, then delete it.
 *
 * Server-only (firebase-admin). Never import from a client component.
 */

import { getStorage } from 'firebase-admin/storage';
import { adminApp } from '@/firebase/admin-config';
import { logger } from '@/lib/utils/logger';
import { MAX_IMPORT_BYTES } from './storage-path';

/**
 * Resolve the bucket name.
 *
 * The Admin app is initialized from a service account WITHOUT a storageBucket
 * option, so `getStorage().bucket()` with no argument throws. We resolve it from
 * env and apply the same `.appspot.com` → `.firebasestorage.app` migration the
 * client config does — a stale env value would otherwise 404 against a bucket
 * alias that does not exist for this project.
 */
export function importBucketName(): string {
  const raw =
    process.env.FIREBASE_STORAGE_BUCKET ||
    process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ||
    '';
  if (!raw) {
    throw new Error(
      'Storage bucket not configured. Set NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET (or FIREBASE_STORAGE_BUCKET).',
    );
  }
  return raw.endsWith('.appspot.com')
    ? raw.replace(/\.appspot\.com$/, '.firebasestorage.app')
    : raw;
}

export type StagedFileError = 'not_found' | 'too_large' | 'download_failed';

export class StagedFileUnavailable extends Error {
  constructor(readonly reason: StagedFileError, message?: string) {
    super(message ?? reason);
    this.name = 'StagedFileUnavailable';
  }
}

export interface StagedFile {
  buffer: Buffer;
  size: number;
  /** Content type recorded on the object (advisory — the caller still sniffs). */
  contentType: string | undefined;
}

/**
 * Download a staged import object. The caller MUST have already validated that
 * `path` belongs to the authenticated user (`isValidImportPath`).
 *
 * Size is checked from object METADATA before any bytes are pulled, so an
 * oversized object can't be streamed into the function's memory first.
 */
export async function readStagedImport(path: string): Promise<StagedFile> {
  const file = getStorage(adminApp).bucket(importBucketName()).file(path);

  let size = 0;
  let contentType: string | undefined;
  try {
    const [meta] = await file.getMetadata();
    size = Number(meta.size ?? 0);
    contentType = meta.contentType;
  } catch (err) {
    const code = (err as { code?: number })?.code;
    if (code === 404) throw new StagedFileUnavailable('not_found');
    throw new StagedFileUnavailable('download_failed', err instanceof Error ? err.message : String(err));
  }

  if (size > MAX_IMPORT_BYTES) throw new StagedFileUnavailable('too_large');

  try {
    const [buffer] = await file.download();
    return { buffer, size: buffer.length, contentType };
  } catch (err) {
    throw new StagedFileUnavailable('download_failed', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Best-effort cleanup. The staging area is transient by design — leaving CV
 * files (which carry names, phone numbers and addresses) sitting in a bucket
 * with public read is exactly the kind of quiet privacy leak we don't want, so
 * every exit path from the route calls this. Failures are logged, never thrown:
 * a cleanup error must not turn a successful import into an error for the user.
 */
export async function deleteStagedImport(path: string): Promise<void> {
  try {
    await getStorage(adminApp).bucket(importBucketName()).file(path).delete({ ignoreNotFound: true });
  } catch (err) {
    logger.warn('[cv-v2 import] staged file cleanup failed', { path, err });
  }
}
