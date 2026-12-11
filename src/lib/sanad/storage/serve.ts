import { sanadLog } from '../redact';
import { allowedFileContentType, validSubjectKey, SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION, type SanadFileDeps, type SanadFileKind } from './files';
import { verifyFileToken } from './links';

export interface SanadFileResponse {
  status: number;
  headers: Record<string, string>;
  body?: Uint8Array;
}

export function sanadFileNotFound(reason: string): SanadFileResponse {
  // Never log bearer tokens, object paths, or underlying errors that may include file data.
  sanadLog.warn('storage', reason);
  return { status: 404, headers: { 'Cache-Control': 'private, no-store, max-age=0' } };
}

const EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4', 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/wav': 'wav',
};

export async function handleSanadFileRequest(
  token: string,
  deps: SanadFileDeps & { runtime: { enabled: boolean }; env: Record<string, string | undefined>; nowMs: number; handoffAuthorized?: boolean },
): Promise<SanadFileResponse> {
  if (!deps.runtime.enabled) return sanadFileNotFound('file request disabled');
  const verified = verifyFileToken(token, deps.env, deps.nowMs);
  if (!verified) return sanadFileNotFound('file link invalid or expired');
  try {
    // Every fetch consults Firestore so a previously minted link cannot bypass revocation.
    const data = (await deps.db.collection(SANAD_FILES_COLLECTION).doc(verified.fileId).get()).data();
    if (data?.kind === 'handoff' && !deps.handoffAuthorized) return sanadFileNotFound('handoff authorization required');
    if (!data || data.status !== 'active') return sanadFileNotFound('file missing or inactive');
    if (typeof data.subjectKey !== 'string' || !validSubjectKey(data.subjectKey)) return sanadFileNotFound('file metadata invalid');
    const barrier = await deps.db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(data.subjectKey).get();
    if (barrier.data()?.revoked === true) return sanadFileNotFound('file subject revoked');
    if (typeof data.contentType !== 'string' || !allowedFileContentType(data.kind as SanadFileKind, data.contentType)
      || data.objectKey !== `sanad/${data.kind}/${verified.fileId}`) return sanadFileNotFound('file metadata invalid');
    const blob = await deps.store.get(data.objectKey);
    if (!blob) return sanadFileNotFound('file blob missing');
    const [current, currentBarrier] = await Promise.all([
      deps.db.collection(SANAD_FILES_COLLECTION).doc(verified.fileId).get(),
      deps.db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(data.subjectKey).get(),
    ]);
    const latest = current.data();
    if (!latest || latest.status !== 'active' || latest.subjectKey !== data.subjectKey
      || latest.objectKey !== data.objectKey || currentBarrier.data()?.revoked === true) {
      return sanadFileNotFound('file revoked during read');
    }
    return {
      status: 200,
      headers: {
        'Content-Type': data.contentType,
        'Content-Disposition': `attachment; filename="${data.kind}.${EXTENSIONS[data.contentType] ?? 'bin'}"`,
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
        'Content-Length': String(blob.bytes.byteLength),
      },
      body: blob.bytes,
    };
  } catch {
    return sanadFileNotFound('file metadata or storage unavailable');
  }
}
