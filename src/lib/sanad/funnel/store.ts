import type { Firestore, DocumentReference, Query } from 'firebase-admin/firestore';
import { initialFunnelState } from './engine';
import { newSubjectId } from './ids';
import { SANAD_FILE_SUBJECTS_COLLECTION } from '../storage/files';
import type { ConsentRecord, FunnelEvent, FunnelState, HandoffEvent, TransportId } from './types';

export const SANAD_CONVERSATIONS_COLLECTION = 'sanad_conversations';
export const SANAD_CONSENTS_COLLECTION = 'sanad_consents';
export const SANAD_HANDOFFS_COLLECTION = 'sanad_handoffs';
export const SANAD_FUNNEL_EVENTS_COLLECTION = 'sanad_funnel_events';
export interface Conversation {
  transport: TransportId; numberHash: string; subjectId: string; revokedSubjects: string[];
  state: FunnelState; lease: { owner: string; untilMs: number } | null; seq: number;
  createdAtMs: number; updatedAtMs: number; purge: { dueAtMs: number; reason: 'erasure' } | null;
  sim?: { staffUid: string; label: string; moderatorActive: boolean };
}
export interface TranscriptEntry {
  dir: 'in' | 'out' | 'note'; kind: string; text: string; fileId: string | null; atMs: number; inboundId: string | null;
}
export type TranscriptMessage = TranscriptEntry & { seq: number };
export class StaleFunnelLease extends Error {
  constructor() { super('StaleFunnelLease'); this.name = 'StaleFunnelLease'; }
}
export function validateInboundId(id: string): void {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) throw new Error('Invalid Sanad inbound id');
}
export function conversationRef(db: Firestore, convId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(convId)) throw new Error('Invalid Sanad conversation id');
  return db.collection(SANAD_CONVERSATIONS_COLLECTION).doc(convId);
}
export async function ensureConversation(db: Firestore, input: {
  convId: string; transport: TransportId; numberHash: string; nowMs: number; synthetic?: boolean;
  sim?: { staffUid: string; label: string };
}): Promise<Conversation> {
  const ref = conversationRef(db, input.convId);
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.exists) return snap.data() as Conversation;
    const doc: Conversation = {
      transport: input.transport, numberHash: input.numberHash, subjectId: newSubjectId(), revokedSubjects: [],
      state: initialFunnelState({ nowMs: input.nowMs, synthetic: input.synthetic }), lease: null, seq: 0,
      createdAtMs: input.nowMs, updatedAtMs: input.nowMs, purge: null,
      ...(input.transport === 'sim' && input.sim ? { sim: { ...input.sim, moderatorActive: true } } : {}),
    };
    tx.create(ref, doc); return doc;
  });
}
// Two providers × (try + retry) × 60 s + voice transcription + storage latency stay far below 600 s.
export async function acquireLease(db: Firestore, convId: string, owner: string, nowMs: number, leaseMs = 600_000):
Promise<{ ok: true; doc: Conversation } | { ok: false }> {
  const ref = conversationRef(db, convId);
  return db.runTransaction(async tx => {
    const doc = (await tx.get(ref)).data() as Conversation | undefined;
    if (!doc || (doc.lease && doc.lease.owner !== owner && doc.lease.untilMs > nowMs)) return { ok: false };
    const lease = { owner, untilMs: nowMs + leaseMs };
    tx.update(ref, { lease }); return { ok: true, doc: { ...doc, lease } };
  });
}
export async function releaseLease(db: Firestore, convId: string, owner: string): Promise<void> {
  const ref = conversationRef(db, convId);
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).data()?.lease?.owner === owner) tx.update(ref, { lease: null });
  });
}
export async function hasProcessedInbound(db: Firestore, convId: string, inboundId: string): Promise<boolean> {
  validateInboundId(inboundId);
  return (await conversationRef(db, convId).collection('inbound').doc(inboundId).get()).exists;
}
export async function commitTurn(db: Firestore, input: {
  convId: string; owner: string; nowMs: number; state: FunnelState; transcript: TranscriptEntry[];
  inboundId: string | null; consents: ConsentRecord[]; handoff: HandoffEvent | null; events: FunnelEvent[]; rotateSubject: boolean;
}): Promise<void> {
  if (input.inboundId !== null) validateInboundId(input.inboundId);
  for (const consent of input.consents) validateInboundId(consent.inboundId);
  if (input.handoff?.inboundId != null) validateInboundId(input.handoff.inboundId);
  const ref = conversationRef(db, input.convId);
  await db.runTransaction(async tx => {
    const doc = (await tx.get(ref)).data() as Conversation | undefined;
    if (!doc || doc.lease?.owner !== input.owner) throw new StaleFunnelLease();
    const handoffRef = input.handoff ? db.collection(SANAD_HANDOFFS_COLLECTION)
      .doc(`${input.convId}_${input.handoff.inboundId ?? 'evt' + input.handoff.atMs}`) : null;
    const handoffExists = handoffRef ? (await tx.get(handoffRef)).exists : false;
    const entries = doc.transport === 'sim' ? input.transcript : [];
    if (input.rotateSubject) tx.set(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(doc.subjectId),
      { revoked: true, revokedAt: new Date(input.nowMs), reason: 'erasure' });
    tx.update(ref, {
      state: input.state, seq: doc.seq + entries.length, updatedAtMs: input.nowMs, lease: null,
      ...(input.rotateSubject ? { subjectId: newSubjectId(), revokedSubjects: [...new Set([...doc.revokedSubjects, doc.subjectId])],
        purge: { dueAtMs: input.nowMs, reason: 'erasure' } } : {}),
    });
    if (input.inboundId !== null) tx.set(ref.collection('inbound').doc(input.inboundId), { atMs: input.nowMs });
    entries.forEach((entry, index) => {
      const seq = doc.seq + index + 1;
      tx.create(ref.collection('messages').doc(String(seq).padStart(8, '0')), { ...entry, seq });
    });
    input.consents.forEach(consent => tx.set(db.collection(SANAD_CONSENTS_COLLECTION)
      .doc(`${input.convId}_${consent.kind}_${consent.inboundId}`),
    { ...consent, convId: input.convId, numberHash: doc.numberHash, transport: doc.transport }));
    if (handoffRef && !handoffExists) tx.create(handoffRef,
      { ...input.handoff, convId: input.convId, transport: doc.transport, status: 'pending' });
    input.events.forEach((event, eventIndex) => tx.create(db.collection(SANAD_FUNNEL_EVENTS_COLLECTION).doc(),
      { ...event, convId: input.convId, transport: doc.transport, turnSeq: doc.seq + 1, eventIndex }));
  });
}
export async function readTranscript(db: Firestore, convId: string, limit = 300): Promise<TranscriptMessage[]> {
  const snap = await conversationRef(db, convId).collection('messages').orderBy('seq', 'desc').limit(limit).get();
  return snap.docs.map(d => d.data() as TranscriptMessage).reverse();
}
export async function listSimConversations(db: Firestore, staffUid: string): Promise<(Conversation & { convId: string })[]> {
  const snap = await db.collection(SANAD_CONVERSATIONS_COLLECTION).where('sim.staffUid', '==', staffUid).get();
  return snap.docs.map(d => ({ ...d.data() as Conversation, convId: d.id })).filter(d => d.transport === 'sim')
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(0, 50);
}
/** Bounded batches; all callers use a single equality filter or a subcollection. */
export async function deleteQuery(db: Firestore, query: Query): Promise<void> {
  for (;;) {
    const snap = await query.limit(400).get();
    if (snap.empty) return;
    await deleteRefs(db, snap.docs.map(d => d.ref));
  }
}
export async function deleteRefs(db: Firestore, refs: DocumentReference[]): Promise<void> {
  for (let i = 0; i < refs.length; i += 400) {
    const batch = db.batch(); refs.slice(i, i + 400).forEach(ref => batch.delete(ref)); await batch.commit();
  }
}
