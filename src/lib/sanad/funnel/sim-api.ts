import { NextResponse } from 'next/server';
import { sanadLog } from '../redact';
import type { Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getSanadRuntime } from '../config';
import { jsearchKeys } from '../sources/keyring';
import { getSanadLlmProviders, getSanadTranscribers } from '../llm/providers';
import { providerRefusal, type SanadEnv } from '../llm/types';
import type { SanadBlobStore } from '../storage/blob-store';
import { purgeFile } from '../storage/files';
import { SANAD_FORWARDS_COLLECTION } from './forwards';
import { privateR2Store, SanadStorageMisconfigured } from '../storage/r2-private';
import { conversationIdFor, numberHashFor, sanadIdKey, SanadIdKeyMissing, simChatKey, simNumberKey } from './ids';
import { conversationRef, type Conversation, type TranscriptMessage } from './store';
import { fileLinkUrl, mintFileToken } from '../storage/links';
import type { FunnelState, OutboundReply } from './types';
import { upgradeFunnelState } from './engine';

export type SimTranscriptMessage = Omit<TranscriptMessage, 'fileId'> & { fileUrl: string | null };
export function simTranscriptView(messages: TranscriptMessage[], env: Record<string, string | undefined> = process.env, nowMs = Date.now()): SimTranscriptMessage[] {
  return messages.map(({ fileId, ...message }) => ({ ...message,
    fileUrl: message.kind === 'document' && fileId
      ? fileLinkUrl(mintFileToken(fileId, { audience: 'staff', ttlSeconds: 300 }, env, nowMs)) : null }));
}
export function simReplyView(replies: OutboundReply[], env: Record<string, string | undefined> = process.env, nowMs = Date.now()) {
  return replies.map(reply => reply.kind === 'text' ? reply : { kind: 'document' as const, caption: reply.caption,
    fileUrl: fileLinkUrl(mintFileToken(reply.fileId, { audience: 'staff', ttlSeconds: 300 }, env, nowMs)) });
}
export function simStateView(state: FunnelState): FunnelState {
  const upgraded = upgradeFunnelState(state);
  return { ...upgraded, cvParts: upgraded.cvParts.map(p => ({ ...p, fileId: null })),
    cvSource: upgraded.cvSource?.map(p => ({ ...p, fileId: null })) ?? null };
}

/**
 * Purge a simulator upload whose turn did not commit — unless a private forward for the same inbound already
 * committed and references it (that record owns the screenshot; a retry finds it and returns its status).
 */
export async function purgeUnownedSimUpload(deps: { db: Firestore; blobStore: SanadBlobStore },
  input: { convId: string; inboundId: string; fileId: string }): Promise<'purged' | 'kept'> {
  const forward = await deps.db.collection(SANAD_FORWARDS_COLLECTION).doc(`${input.convId}_${input.inboundId}`).get();
  if (forward.data()?.fileId === input.fileId) return 'kept';
  const state = (await conversationRef(deps.db, input.convId).get()).data()?.state as FunnelState | undefined;
  if ([...state?.cvParts ?? [], ...state?.cvSource ?? []].some(p => p.fileId === input.fileId)) return 'kept';
  await purgeFile({ db: deps.db, store: deps.blobStore }, input.fileId);
  return 'purged';
}

export function simCapabilities(db: Firestore, env: SanadEnv) {
  const providers = getSanadLlmProviders(env, { db, pool: 'free' });
  return {
    customerAi: providers.some(p => providerRefusal(p, 'customer', env) === null),
    publicAi: providers.some(p => providerRefusal(p, 'public', env) === null),
    voice: getSanadTranscribers(env, { db, pool: 'free' }).some(t => providerRefusal(t, 'customer', env) === null),
    search: Boolean(jsearchKeys(env).length),
  };
}

export const SIM_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** A request owns its upload until the turn succeeds; cleanup finishes before returning or throwing. */
export async function withSimUploadCleanup<T extends { status: string }>(fileId: string | undefined,
  runTurn: () => Promise<T>, purge: (fileId: string) => Promise<void>): Promise<T> {
  let succeeded = false;
  try {
    const result = await runTurn();
    succeeded = result.status === 'ok';
    return result;
  } finally {
    if (!succeeded && fileId) {
      try { await purge(fileId); }
      catch { sanadLog.error('sim', 'unused upload cleanup failed', { fileId }); }
    }
  }
}
export class SimPayloadTooLarge extends Error {}
/** Bound chunked uploads too, before multipart parsing buffers the whole envelope. */
export async function boundedSimBody(request: Request): Promise<Response> {
  const max = SIM_MAX_UPLOAD_BYTES + 64 * 1024;
  if (Number(request.headers.get('content-length')) > max) throw new SimPayloadTooLarge();
  if (!request.body) return new Response(null, { headers: request.headers });
  const reader = request.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > max) { await reader.cancel(); throw new SimPayloadTooLarge(); }
      chunks.push(Uint8Array.from(next.value).buffer);
    }
  } finally { reader.releaseLock(); }
  return new Response(new Blob(chunks), { headers: request.headers });
}
export function simLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const label = value.trim();
  return label.length >= 1 && label.length <= 40 && /^[\p{L}\p{N} _-]+$/u.test(label) ? label : null;
}
export async function simContext() {
  const runtime = await getSanadRuntime();
  if (!runtime.enabled) return NextResponse.json({ error: 'disabled' }, { status: 404 });
  sanadIdKey();
  return { db: getAdminDb(), blobStore: privateR2Store(), runtime };
}
export function simIdentity(uid: string, label: string) {
  const chatKey = simChatKey(uid, label), numberKey = simNumberKey(uid, label);
  return { chatKey, numberKey, convId: conversationIdFor('sim', chatKey), numberHash: numberHashFor(numberKey) };
}
export async function ownSimConversation(db: ReturnType<typeof getAdminDb>, convId: string, uid: string): Promise<Conversation | null> {
  const doc = (await conversationRef(db, convId).get()).data() as Conversation | undefined;
  return doc?.transport === 'sim' && doc.sim?.staffUid === uid ? doc : null;
}
export function simKnownError(error: unknown): NextResponse | null {
  if (error instanceof SanadIdKeyMissing) return NextResponse.json({ error: 'id_key_missing' }, { status: 503 });
  if (error instanceof SanadStorageMisconfigured) return NextResponse.json({ error: 'storage_unconfigured' }, { status: 503 });
  return null;
}
