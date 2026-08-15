'use client';

/**
 * Browser → Firebase Storage direct upload for CV import.
 *
 * See `storage-path.ts` for why the file no longer travels through the API
 * route. This module owns only the browser half: put the bytes in the user's
 * staging folder and hand back the path.
 *
 * It uses `uploadBytesResumable` rather than `uploadBytes` so we can report
 * progress (a 12 MB scan on a phone connection is not an instant operation and
 * a frozen spinner reads as a hang) and so we can CANCEL an in-flight upload
 * when the user closes the modal or picks a different file.
 */

import { ref as storageRef, uploadBytesResumable } from 'firebase/storage';
import { storage } from '@/firebase/config';
import {
  MAX_IMPORT_BYTES,
  IMPORT_EXTENSIONS,
  buildImportPath,
  importExtensionFor,
} from './storage-path';

export type UploadFailureReason = 'too_large' | 'unsupported_type' | 'cancelled' | 'upload_failed';

export class ImportUploadError extends Error {
  constructor(readonly reason: UploadFailureReason, message?: string) {
    super(message ?? reason);
    this.name = 'ImportUploadError';
  }
}

export interface UploadImportFileOptions {
  /** Called with 0-100 as bytes land. */
  onProgress?: (percent: number) => void;
  /** Abort the upload (modal closed, new file picked, component unmounted). */
  signal?: AbortSignal;
}

export interface UploadedImportFile {
  /** Storage path to POST to the import route. */
  storagePath: string;
  /** Content type we actually stored the object with. */
  contentType: string;
  size: number;
}

/**
 * Upload `file` to `cv-v2/imports/{uid}/…` and resolve with its storage path.
 * Validation here is a UX guard only — the server re-checks size and sniffs the
 * real magic bytes, and the Storage rules independently cap size/content-type.
 */
export async function uploadImportFile(
  file: File,
  uid: string,
  opts: UploadImportFileOptions = {},
): Promise<UploadedImportFile> {
  if (file.size > MAX_IMPORT_BYTES) throw new ImportUploadError('too_large');

  const ext = importExtensionFor(file);
  if (!ext) throw new ImportUploadError('unsupported_type');

  // Trust our own extension→MIME map over the browser-reported type: some
  // Android pickers hand back `application/octet-stream` for a real PDF, which
  // the Storage content-type rule would then reject.
  const contentType = IMPORT_EXTENSIONS[ext];
  const storagePath = buildImportPath(uid, ext);
  const task = uploadBytesResumable(storageRef(storage, storagePath), file, { contentType });

  const onAbort = () => task.cancel();
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    await new Promise<void>((resolve, reject) => {
      task.on(
        'state_changed',
        (snap) => {
          if (!opts.onProgress || snap.totalBytes === 0) return;
          opts.onProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
        },
        (err) => {
          const code = (err as { code?: string })?.code ?? '';
          reject(
            new ImportUploadError(
              code === 'storage/canceled' ? 'cancelled' : 'upload_failed',
              err instanceof Error ? err.message : String(err),
            ),
          );
        },
        () => resolve(),
      );
    });
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
  }

  return { storagePath, contentType, size: file.size };
}
