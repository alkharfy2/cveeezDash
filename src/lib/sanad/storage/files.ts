import { createHash, randomBytes } from 'node:crypto';
import type { Firestore, Timestamp } from 'firebase-admin/firestore';
import { sanadLog } from '../redact';
import type { SanadBlobStore } from './blob-store';

export type SanadFileKind = 'cv' | 'voice' | 'image' | 'pdf' | 'kit' | 'handoff';
export type SanadFileStatus = 'pending' | 'active' | 'revoked' | 'purging' | 'purged';
export interface SanadFile {
  handoffConversationId?: string;
  kind: SanadFileKind;
  subjectKey: string;
  objectKey: string;
  contentType: string;
  bytes: number;
  sha256: string;
  status: SanadFileStatus;
  createdAt: Date | Timestamp;
  revokedAt?: Date | Timestamp;
  revokeReason?: string;
  purgedAt?: Date | Timestamp;
}

export interface SanadFileDeps { db: Firestore; store: SanadBlobStore }
export const SANAD_FILES_COLLECTION = 'sanad_files';
export const SANAD_FILE_SUBJECTS_COLLECTION = 'sanad_file_subjects';
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Staff handoff attachments retain the existing gateway download bound. CV processing stays at 5 MB. */
export const MAX_HANDOFF_FILE_BYTES = 30 * 1024 * 1024;
const TYPES: Record<SanadFileKind, readonly string[]> = {
  cv: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  voice: ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/wav'],
  image: ['image/jpeg', 'image/png', 'image/webp'],
  pdf: ['application/pdf'],
  kit: ['application/pdf'],
  handoff: [], // Staff attachments are downloaded only, never interpreted or transcribed.

};

export function normalizeFileContentType(contentType: string): string {
  return contentType.split(';', 1)[0].trim().toLowerCase();
}

export function allowedFileContentType(kind: SanadFileKind, contentType: string): boolean {
  if (kind === 'handoff') return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(contentType);
  return Object.hasOwn(TYPES, kind) && TYPES[kind].includes(contentType);
}

export function validFileId(fileId: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(fileId);
}

export function validSubjectKey(subjectKey: string): boolean {
  return /^[A-Za-z0-9_-]{8,128}$/.test(subjectKey);
}

export async function storeFile(
  { db, store }: SanadFileDeps,
  input: { kind: SanadFileKind; subjectKey: string; bytes: Uint8Array; contentType: string },
): Promise<{ fileId: string; error?: 'blob_put_failed' } | { error: 'subject_revoked'; fileId?: never }> {
  if (!(input.bytes instanceof Uint8Array)) throw new Error('Invalid Sanad file');
  // Own the buffer so callers cannot change the bytes after validation or hashing.
  const bytes = Uint8Array.from(input.bytes);
  const contentType = normalizeFileContentType(input.contentType);
  if (!allowedFileContentType(input.kind, contentType) || bytes.byteLength === 0
    || bytes.byteLength > (input.kind === 'handoff' ? MAX_HANDOFF_FILE_BYTES : MAX_FILE_BYTES) || !validSubjectKey(input.subjectKey)) {
    throw new Error('Invalid Sanad file');
  }
  const fileId = randomBytes(16).toString('base64url');
  const objectKey = `sanad/${input.kind}/${fileId}`;
  const ref = db.collection(SANAD_FILES_COLLECTION).doc(fileId);
  const subjectRef = db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(input.subjectKey);
  const metadata: SanadFile = {
    kind: input.kind, subjectKey: input.subjectKey, objectKey, contentType,
    bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'),
    status: 'pending', createdAt: new Date(),
  };
  const created = await db.runTransaction(async (tx) => {
    if ((await tx.get(subjectRef)).data()?.revoked) return false;
    tx.create(ref, metadata);
    return true;
  });
  if (!created) return { error: 'subject_revoked' };
  try {
    await store.put(objectKey, bytes, contentType);
  } catch {
    // A failed response does not prove the upload failed to persist.
    try { await store.delete(objectKey); }
    catch { sanadLog.error('storage', 'failed upload cleanup failed'); }
    // Storage errors may embed request bodies or signed URLs; return only a fixed code.
    sanadLog.error('storage', 'blob put failed; metadata remains pending');
    return { fileId, error: 'blob_put_failed' };
  }
  const purged = await db.runTransaction(async (tx) => {
    const [snap, subject] = await Promise.all([tx.get(ref), tx.get(subjectRef)]);
    if (snap.data()?.status === 'pending') {
      const barrier = subject.data();
      tx.update(ref, barrier?.revoked
        ? { status: 'revoked', revokedAt: barrier.revokedAt, revokeReason: barrier.reason }
        : { status: 'active' });
    }
    return !snap.exists || ['purging', 'purged'].includes(snap.data()?.status);
  });
  // A purge racing the upload must also remove a blob that arrived after deletion.
  if (purged) {
    try { await store.delete(objectKey); }
    catch (error) {
      sanadLog.error('storage', 'late blob cleanup failed');
      throw error;
    }
  }
  return { fileId };
}

export async function revokeFile(db: Firestore, fileId: string, reason: string): Promise<void> {
  if (!validFileId(fileId)) return;
  const ref = db.collection(SANAD_FILES_COLLECTION).doc(fileId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (['active', 'pending'].includes(snap.data()?.status)) {
      tx.update(ref, { status: 'revoked', revokedAt: new Date(), revokeReason: reason });
    }
  });
}

export async function revokeSubjectFiles(db: Firestore, subjectKey: string, reason: string): Promise<void> {
  if (!validSubjectKey(subjectKey)) throw new Error('Invalid Sanad subject');
  await db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectKey).set({ revoked: true, revokedAt: new Date(), reason });
  const files = await db.collection(SANAD_FILES_COLLECTION).where('subjectKey', '==', subjectKey).get();
  for (const doc of files.docs) {
    if (['active', 'pending'].includes(doc.data().status)) await revokeFile(db, doc.id, reason);
  }
}

export async function purgeFile({ db, store }: SanadFileDeps, fileId: string): Promise<void> {
  if (!validFileId(fileId)) return;
  const ref = db.collection(SANAD_FILES_COLLECTION).doc(fileId);
  const target = await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!data) return null;
    if (data.status !== 'purged') tx.update(ref, { status: 'purging' });
    return { objectKey: data.objectKey as string, purged: data.status === 'purged' };
  });
  if (target === null) return;
  await store.delete(target.objectKey);
  if (target.purged) return;
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    if (!current || current.status !== 'purging') return;
    tx.set(ref, { kind: current.kind, subjectKey: current.subjectKey, objectKey: current.objectKey, status: 'purged', purgedAt: new Date() });
  });
}

export async function readFileForSubject(
  { db, store }: SanadFileDeps, fileId: string, subjectKey: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  if (!validFileId(fileId) || !validSubjectKey(subjectKey)) return null;
  const data = (await db.collection(SANAD_FILES_COLLECTION).doc(fileId).get()).data();
  if (!data || data.status !== 'active' || data.subjectKey !== subjectKey) return null;
  try {
    const barrier = await db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(data.subjectKey).get();
    if (barrier.data()?.revoked === true) return null;
  } catch { return null; }
  const blob = await store.get(data.objectKey);
  try {
    const [current, barrier] = await Promise.all([
      db.collection(SANAD_FILES_COLLECTION).doc(fileId).get(),
      db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectKey).get(),
    ]);
    const latest = current.data();
    if (!latest || latest.status !== 'active' || latest.subjectKey !== subjectKey
      || latest.objectKey !== data.objectKey || barrier.data()?.revoked === true) return null;
  } catch { return null; }
  return blob ? { bytes: blob.bytes, contentType: data.contentType } : null;
}
