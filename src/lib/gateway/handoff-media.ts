import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import type { Operator } from '@/lib/api-auth';
import { canSeeConversation } from '@/lib/whatsapp/ownership';
import { canAccessConversationBrand, conversationBrand } from '@/lib/whatsapp/brand-access';
import { conversationIdFor } from '@/lib/sanad/funnel/ids';
import { MAX_HANDOFF_FILE_BYTES, storeFile, type SanadFileDeps } from '@/lib/sanad/storage/files';
import { mintFileToken, verifyFileToken } from '@/lib/sanad/storage/links';
import { handleSanadFileRequest } from '@/lib/sanad/storage/serve';
import { fetchWahaMediaBytes } from './waha-client';
import { protectedConversation } from './privacy';

export async function storeHandoffBytes(deps: SanadFileDeps, conversationId: string, bytes: Uint8Array, contentType: string) {
  const g = (await deps.db.collection('gateway_conversations').doc(conversationId).get()).data();
  if (!protectedConversation(g)) throw new Error('handoff_not_protected');
  const id = g?.sanad?.convId ?? conversationIdFor('gateway', conversationId);
  const c = (await deps.db.collection('sanad_conversations').doc(id).get()).data();
  if (typeof c?.subjectId !== 'string') throw new Error('handoff_subject_unavailable');
  const result = await storeFile(deps, { kind: 'handoff', subjectKey: c.subjectId, bytes, contentType });
  if (result.error) throw new Error('handoff_storage_unavailable');
  await deps.db.collection('sanad_files').doc(result.fileId).update({ handoffConversationId: conversationId });
  return result.fileId;
}

/** Called after webhook persistence, and on demand if that callback was interrupted. No transcription. */
export async function persistHandoffMedia(deps: SanadFileDeps, messageId: string): Promise<string | null> {
  const ref = deps.db.collection('gateway_messages').doc(messageId), message = (await ref.get()).data();
  if (message?.sanadFileId) return message.sanadFileId;
  if (!message?.sanadHandoffMedia || message.privacy !== 'sanad') return null;
  const bytes = await fetchWahaMediaBytes(message.channelNumberId, message.providerMessageId,
    message.content?.fileName, message.content?.mimeType, MAX_HANDOFF_FILE_BYTES);
  if (!bytes) return null;
  const fileId = await storeHandoffBytes(deps, message.conversationId, bytes, message.content?.mimeType ?? 'application/octet-stream');
  await ref.update({ sanadFileId: fileId, mediaPending: FieldValue.delete() });
  return fileId;
}

export async function handoffFileAllowed(deps: SanadFileDeps, fileId: string, staff: Operator): Promise<boolean> {
  const f = (await deps.db.collection('sanad_files').doc(fileId).get()).data();
  if (f?.kind !== 'handoff' || typeof f.handoffConversationId !== 'string') return false;
  const g = (await deps.db.collection('gateway_conversations').doc(f.handoffConversationId).get()).data();
  if (!g || !protectedConversation(g) || g.sanad?.owner !== 'human') return false;
  return canSeeConversation({ ...g, channel: 'gateway' }, staff)
    && canAccessConversationBrand({ ...staff.access, uid: staff.uid, role: staff.role }, conversationBrand('gateway', g.brandId), g);
}
export async function issueHandoffLink(deps: SanadFileDeps, messageId: string, staff: Operator, env: Record<string, string | undefined> = process.env, nowMs = Date.now()) {
  const message = (await deps.db.collection('gateway_messages').doc(messageId).get()).data();
  if (!message?.sanadHandoffMedia || typeof message.conversationId !== 'string') return null;
  const g = (await deps.db.collection('gateway_conversations').doc(message.conversationId).get()).data();
  if (!g || g.sanad?.owner !== 'human' || !canSeeConversation({ ...g, channel: 'gateway' }, staff)
    || !canAccessConversationBrand({ ...staff.access, uid: staff.uid, role: staff.role }, conversationBrand('gateway', g.brandId), g)) return null;
  const fileId = await persistHandoffMedia(deps, messageId);
  if (!fileId || !await handoffFileAllowed(deps, fileId, staff)) return null;
  const token = mintFileToken(fileId, { audience: 'staff', ttlSeconds: 60 }, env, nowMs);
  await deps.db.collection('sanad_file_access').add({ fileId, actorUid: staff.uid, action: 'link', atMs: nowMs,
    conversationKey: createHash('sha256').update(message.conversationId).digest('hex') });
  return `/api/sanad/files/handoff?token=${encodeURIComponent(token)}`;
}
export async function serveHandoffFile(deps: SanadFileDeps, token: string, staff: Operator, env: Record<string, string | undefined> = process.env, nowMs = Date.now()) {
  const verified = verifyFileToken(token, env, nowMs);
  if (!verified || verified.audience !== 'staff' || !await handoffFileAllowed(deps, verified.fileId, staff)) return null;
  const result = await handleSanadFileRequest(token, { ...deps, runtime: { enabled: true }, env, nowMs, handoffAuthorized: true });
  if (result.status === 200 && !await handoffFileAllowed(deps, verified.fileId, staff)) return null;
  if (result.status === 200) await deps.db.collection('sanad_file_access').add({ fileId: verified.fileId, actorUid: staff.uid, action: 'read', atMs: nowMs });
  return result;
}
