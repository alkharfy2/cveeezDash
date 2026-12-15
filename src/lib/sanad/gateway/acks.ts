import type { Firestore } from 'firebase-admin/firestore';
import { gatewayInboundId } from './ids';
import { parseGatewaySessions } from './config';
import { recordDigestDelivery } from '../daily/delivery';
import { applyKitDelivery, recordSummaryDelivery, type SummaryDeliveryEntry } from '../daily/summary-delivery';
import { sanadLog } from '../redact';
import { recordPreviewDelivery, type PreviewDelivery } from '../funnel/preview-claim';

export const SANAD_ACKS_COLLECTION = 'sanad_outbox_acks';
export type AckLevel = -1 | 0 | 1 | 2 | 3 | 4;
export interface Ack { level: AckLevel; atMs: number }
export interface AckState { ack?: Ack; ackError?: Ack }
export interface AckIndex {
  entryId?: string; session: string; level: AckLevel; levelAtMs: number; history: Ack[]; early?: boolean;
}
const LEVELS: Record<string, AckLevel> = { ERROR: -1, PENDING: 0, SERVER: 1, DEVICE: 2, READ: 3, PLAYED: 4 };
export function sanadAckLevel(ack: unknown, ackName?: unknown): AckLevel | null {
  if (typeof ack === 'number' && Number.isInteger(ack) && ack >= -1 && ack <= 4) return ack as AckLevel;
  return typeof ackName === 'string' ? LEVELS[ackName.toUpperCase()] ?? null : null;
}
/** Errors never regress delivery, and a delivered message cannot subsequently acquire an error. */
export function mergeSanadAck(state: AckState, incoming: Ack): AckState {
  if (incoming.level === -1) return (state.ack?.level ?? -1) >= 2 || state.ackError
    ? state : { ...state, ackError: incoming };
  return incoming.level <= (state.ack?.level ?? -1) ? state : { ...state, ack: incoming };
}
export function appendAckHistory(history: Ack[], incoming: Ack): Ack[] {
  if (history.some(a => a.level === incoming.level && a.atMs === incoming.atMs)) return history;
  return [...history, incoming].slice(-8);
}
export function ackStateFromIndex(index: AckIndex): AckState {
  // The high-water mark survives even when its event has fallen outside the bounded history.
  const highWaterInHistory = index.history.some(a => a.level === index.level && a.atMs === index.levelAtMs);
  let state: AckState = !highWaterInHistory && index.level >= 0
    ? { ack: { level: index.level, atMs: index.levelAtMs } } : {};
  for (const ack of index.history) state = mergeSanadAck(state, ack);
  return mergeSanadAck(state, { level: index.level, atMs: index.levelAtMs });
}
export function mergeAckIndex(index: AckIndex | undefined, session: string, incoming: Ack): AckIndex {
  if (index?.level === incoming.level && index.levelAtMs === incoming.atMs) return index;
  const forward = !index || incoming.level > index.level;
  return { ...index, session, level: forward ? incoming.level : index.level,
    levelAtMs: forward ? incoming.atMs : index.levelAtMs,
    history: appendAckHistory(index?.history ?? [], incoming) };
}
// Only opaque HMAC keys are retained; TTL and size cap bound non-Sanad traffic.
const misses = new Map<string, number>();
export function registerSanadMessage(session: string, providerMessageId: string, env?: Record<string, string | undefined>): void {
  misses.delete(gatewayInboundId(session, providerMessageId, env));
}
const inflight = new Map<string, number>();
export function markSessionInflight(session: string, now: number): void { inflight.set(session, now); }
export function isSessionInflight(session: string, now: number): boolean {
  const at = inflight.get(session);
  if (at === undefined) return false;
  if (now - at > 60_000) { inflight.delete(session); return false; }
  return now >= at;
}
/** Shared in-flight marker: during blue/green the slot that sends is not always the slot that receives its acks (S3#14). */
export const SHARED_INFLIGHT_FIELD = 'inflightAtMs';
async function sharedInflight(db: Firestore, session: string, now: number): Promise<boolean> {
  const at = (await db.collection('sanad_gateway_sessions').doc(session).get()).data()?.[SHARED_INFLIGHT_FIELD];
  return typeof at === 'number' && now >= at && now - at <= 60_000;
}
export async function recordSanadAck(deps: { db: Firestore; env?: Record<string, string | undefined>; now?: () => number }, input: {
  session: string; providerMessageId: string; level: AckLevel; atMs: number;
}): Promise<void> {
  if (!input.session || !input.providerMessageId || sanadAckLevel(input.level) === null || !Number.isFinite(input.atMs)) return;
  const key = gatewayInboundId(input.session, input.providerMessageId, deps.env);
  const now = deps.now ?? Date.now;
  if (!isSessionInflight(input.session, now()) && (misses.get(key) ?? 0) > now()) return;
  misses.delete(key);
  const ref = deps.db.collection(SANAD_ACKS_COLLECTION).doc(key);
  // Unknown, non-Sanad acks cost exactly one read and no transaction/write.
  const initial = await ref.get();
  let inflight = isSessionInflight(input.session, now());
  // Only Sanad's own sessions pay the extra read; other lines' unknown acks stay at one read.
  if (!initial.exists && !inflight && parseGatewaySessions(deps.env).has(input.session))
    inflight = await sharedInflight(deps.db, input.session, now());
  if (!initial.exists && !inflight) {
    if (misses.size >= 1000) misses.delete(misses.keys().next().value!);
    misses.set(key, now() + 30_000);
    return;
  }
  const entryId = await deps.db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data() as AckIndex | undefined;
    if (!current?.entryId && !inflight) return;
    const entryRef = current?.entryId ? deps.db.collection('sanad_outbox').doc(current.entryId) : null;
    const entry = entryRef ? (await tx.get(entryRef)).data() as (AckState & SummaryDeliveryEntry & PreviewDelivery & { digestId?: string }) | undefined : undefined;
    const incoming: Ack = { level: input.level, atMs: input.atMs };
    const next = mergeAckIndex(current, input.session, incoming);
    const delivery = entry ? mergeSanadAck(entry, incoming).ack : undefined;
    if (entry?.digestId && delivery && delivery.level >= 2) await recordDigestDelivery(deps.db, tx, entry.digestId, delivery.atMs);
    if ((entry?.summaryId || entry?.kitApplicationId) && entryRef && delivery && delivery.level >= 2) await recordSummaryDelivery(deps.db, tx, entryRef.id, entry, delivery.atMs);
    if (entry && entryRef && delivery && delivery.level >= 2) await recordPreviewDelivery(deps.db, tx, entryRef.id, entry, delivery.atMs);
    if (entryRef && entry) {
      const merged = mergeSanadAck(entry, incoming);
      if (merged !== entry) tx.update(entryRef, { ...(merged.ack ? { ack: merged.ack } : {}),
        ...(merged.ackError ? { ackError: merged.ackError } : {}) });
    }
    if (!current || JSON.stringify(current) !== JSON.stringify(next)) tx.set(ref, {
      ...next, ...(!current?.entryId ? { early: true } : {}),
    });
    return entry?.kitApplicationId ? entryRef?.id : undefined;
  });
  if (entryId) {
    try { await applyKitDelivery(deps.db, entryId); }
    catch { sanadLog.error('daily:kit', 'delivery pending', { entryId }); }
  }
}
