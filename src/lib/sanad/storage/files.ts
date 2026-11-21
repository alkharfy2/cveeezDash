import { createHash, randomBytes } from 'node:crypto';
import type { Firestore, Timestamp } from 'firebase-admin/firestore';
import { sanadLog } from '../redact';
import type { SanadBlobStore } from './blob-store';

export type SanadFileKind = 'cv' | 'voice' | 'image' | 'pdf' | 'kit';
export type SanadFileStatus = 'pending' | 'active' | 'revoked' | 'purged';
export interface SanadFile {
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
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const TYPES: Record<SanadFileKind, readonly string[]> = {
  cv: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  voice: ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/wav'],
  image: ['image/jpeg', 'image/png', 'image/webp'],
  pdf: ['application/pdf'],
  kit: ['application/pdf'],
};

export function normalizeFileContentType(contentType: string): string {
  return contentType.split(';', 1)[0].trim().toLowerCase();
}

export function allowedFileContentType(kind: SanadFileKind, contentType: string): boolean {
  return Object.hasOwn(TYPES, kind) && TYPES[kind].includes(contentType);
}

export function validFileId(fileId: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(fileId);
}

export async function storeFile(
  { db, store }: SanadFileDeps,
  input: { kind: SanadFileKind; subjectKey: string; bytes: Uint8Array; contentType: string },
): Promise<{ fileId: string; error?: 'blob_put_failed' }> {
  const contentType = normalizeFileContentType(input.contentType);
  if (!allowedFileContentType(input.kind, contentType) || input.bytes.byteLength === 0
    || input.bytes.byteLength > MAX_FILE_BYTES || !input.subjectKey.trim()) {
    throw new Error('Invalid Sanad file');
  }
  // Own the buffer so callers cannot change the bytes after validation or hashing.
  const bytes = Uint8Array.from(input.bytes);
  const fileId = randomBytes(16).toString('base64url');
  const objectKey = `sanad/${input.kind}/${fileId}`;
  const ref = db.collection(SANAD_FILES_COLLECTION).doc(fileId);
  const metadata: SanadFile = {
    kind: input.kind, subjectKey: input.subjectKey, objectKey, contentType,
    bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'),
    status: 'pending', createdAt: new Date(),
  };
  await ref.create(metadata);
  try {
    await store.put(objectKey, bytes, contentType);
  } catch {
    // Storage errors may embed request bodies or signed URLs; return only a fixed code.
    sanadLog.error('storage', 'blob put failed; metadata remains pending');
    return { fileId, error: 'blob_put_failed' };
  }
  const purged = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.data()?.status === 'pending') tx.update(ref, { status: 'active' });
    return !snap.exists || snap.data()?.status === 'purged';
  });
  // A purge racing the upload must also remove a blob that arrived after deletion.
  if (purged) await store.delete(objectKey);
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
  const files = await db.collection(SANAD_FILES_COLLECTION).where('subjectKey', '==', subjectKey).get();
  for (const doc of files.docs) {
    if (['active', 'pending'].includes(doc.data().status)) await revokeFile(db, doc.id, reason);
  }
}

export async function purgeFile({ db, store }: SanadFileDeps, fileId: string): Promise<void> {
  if (!validFileId(fileId)) return;
  const ref = db.collection(SANAD_FILES_COLLECTION).doc(fileId);
  const snap = await ref.get();
  const data = snap.data();
  if (!data || data.status === 'purged') return;
  await store.delete(data.objectKey);
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    if (!current || current.status === 'purged') return;
    tx.set(ref, { kind: current.kind, subjectKey: current.subjectKey, status: 'purged', purgedAt: new Date() });
  });
}

export async function readFileForSubject(
  { db, store }: SanadFileDeps, fileId: string, subjectKey: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  if (!validFileId(fileId)) return null;
  const data = (await db.collection(SANAD_FILES_COLLECTION).doc(fileId).get()).data();
  if (!data || data.status !== 'active' || data.subjectKey !== subjectKey) return null;
  const blob = await store.get(data.objectKey);
  return blob ? { bytes: blob.bytes, contentType: data.contentType } : null;
}
