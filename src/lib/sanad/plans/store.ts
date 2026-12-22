import type { Firestore, Transaction } from 'firebase-admin/firestore';
import type { SanadTrack, Subscription } from './types';
import { readSanadPlans } from './config';
import { SANAD_TRACK_IDS } from '../tracks';
import { appendFreePeriod, guarantee2DueAt, guaranteePeriod, startOnFirstList } from './subscription';

export const SANAD_SUBSCRIPTIONS_COLLECTION = 'sanad_subscriptions';
export const SANAD_ACTIVATIONS_COLLECTION = 'sanad_activations';
export const SANAD_SEATS_COLLECTION = 'sanad_seats';
export const SANAD_WAITLIST_COLLECTION = 'sanad_waitlist';
export function subscriptionRef(db: Firestore, convId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(convId)) throw new Error('invalid_conv_id');
  return db.collection(SANAD_SUBSCRIPTIONS_COLLECTION).doc(convId);
}
export async function releaseSeat(db: Firestore, tx: Transaction, sub: Pick<Subscription, 'seatHeld' | 'track'>): Promise<void> {
  if (!sub.seatHeld || !sub.track) return;
  const ref = db.collection(SANAD_SEATS_COLLECTION).doc(sub.track), snap = await tx.get(ref);
  tx.set(ref, { held: Math.max(0, heldSeats(snap.data()?.held) - 1) });
}
export function heldSeats(raw: unknown): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0;
}
export async function seatUsage(db: Firestore): Promise<Record<SanadTrack, { held: number; cap: number | null }>> {
  return db.runTransaction(async tx => {
    const config = await readSanadPlans(db, tx);
    const docs = await tx.getAll(...SANAD_TRACK_IDS.map(track => db.collection(SANAD_SEATS_COLLECTION).doc(track)));
    return Object.fromEntries(SANAD_TRACK_IDS.map((track, i) => [track,
      { held: heldSeats(docs[i].data()?.held), cap: config.seats[track] }])) as Record<SanadTrack, { held: number; cap: number | null }>;
  });
}
export interface WaitlistEntry {
  convId: string; track: SanadTrack; gatewayConversationId: string | null; session: string | null; by: string;
  atMs: number; status: 'waiting' | 'removed' | 'activated'; updatedAtMs: number;
}
export async function addToWaitlist(db: Firestore, input: Omit<WaitlistEntry, 'status' | 'updatedAtMs'>): Promise<WaitlistEntry> {
  const ref = db.collection(SANAD_WAITLIST_COLLECTION).doc(subscriptionRef(db, input.convId).id);
  return db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() as WaitlistEntry | undefined;
    if (old?.status === 'waiting') return old;
    const doc: WaitlistEntry = { ...input, status: 'waiting', updatedAtMs: input.atMs };
    tx.set(ref, doc); return doc;
  });
}
export async function removeFromWaitlist(db: Firestore, convId: string, opts: { by: string; nowMs: number }): Promise<void> {
  const ref = db.collection(SANAD_WAITLIST_COLLECTION).doc(subscriptionRef(db, convId).id);
  await db.runTransaction(async tx => {
    // An activated entry keeps its status: removal only applies to someone still waiting.
    if ((await tx.get(ref)).data()?.status === 'waiting') tx.update(ref, { status: 'removed', by: opts.by, updatedAtMs: opts.nowMs });
  });
}
export async function listWaitlist(db: Firestore, limit = 50): Promise<WaitlistEntry[]> {
  const snap = await db.collection(SANAD_WAITLIST_COLLECTION).where('status', '==', 'waiting').orderBy('atMs')
    .limit(Math.min(500, Math.max(1, Math.floor(limit)))).get();
  return snap.docs.map(d => d.data() as WaitlistEntry);
}
export interface GuaranteeProgressInput {
  kind: 'email_send' | 'kit_delivered' | 'approved_send' | 'interview_reported'; atMs: number;
}
/** Plan multiple events together so an email and its approval cannot overwrite one another. Reads only. */
export async function planGuaranteeProgress(db: Firestore, tx: Transaction, convId: string,
  input: GuaranteeProgressInput | readonly GuaranteeProgressInput[]): Promise<() => void> {
    const inputs = Array.isArray(input) ? input : [input as GuaranteeProgressInput];
    const ref = subscriptionRef(db, convId), sub = (await tx.get(ref)).data() as Subscription | undefined;
    if (!sub || sub.test) return () => {};
    const events = inputs.filter(event => guaranteePeriod(sub, event.atMs)?.guarantee);
    if (!events.length) return () => {};
    const config = await readSanadPlans(db, tx);
    for (const event of events) {
      const period = guaranteePeriod(sub, event.atMs)!, g = period.guarantee!;
      // A trial counts the jobs on its lists instead (planListSent).
      if (g.type !== 'listed_jobs' && (event.kind === 'email_send' || (event.kind === 'kit_delivered' && g.type === 'kits_or_sends'))) g.count++;
      if (event.kind === 'approved_send') g.approvedSends++;
      if (event.kind === 'interview_reported') g.interviewReported = true;
      if (guarantee2DueAt(period, config, event.atMs) && sub.flags.guarantee2 !== 'granted') sub.flags.guarantee2 = 'due';
      if (event.kind === 'interview_reported' && sub.flags.guarantee2 === 'due') delete sub.flags.guarantee2;
      sub.updatedAtMs = Math.max(sub.updatedAtMs, event.atMs);
    }
    return () => { tx.set(ref, sub); };
}
/** A job list is being marked sent: it starts a waiting trial, and each job on it counts toward the trial's promise.
 * Reads only; the returned function writes. A list already marked sent changes nothing. */
export async function planListSent(db: Firestore, tx: Transaction, convId: string, digestId: string, atMs: number): Promise<() => void> {
  const ref = subscriptionRef(db, convId), [subDoc, digestDoc] = await tx.getAll(ref, db.collection('sanad_digests').doc(digestId));
  const sub = subDoc.data() as Subscription | undefined, digest = digestDoc.data() as { items?: unknown[]; sentAtMs?: number } | undefined;
  if (!sub || sub.status !== 'active' || !digest?.items?.length || digest.sentAtMs !== undefined) return () => {};
  const next = structuredClone(startOnFirstList(sub, atMs)), guarantee = guaranteePeriod(next, atMs)?.guarantee;
  if (guarantee?.type === 'listed_jobs') guarantee.count += digest.items.length;
  else if (next.endsAtMs === sub.endsAtMs) return () => {};
  return () => { tx.set(ref, { ...next, updatedAtMs: Math.max(sub.updatedAtMs, atMs) }); };
}
export async function recordGuaranteeProgress(db: Firestore, convId: string, input: GuaranteeProgressInput): Promise<void> {
  await db.runTransaction(async tx => { const write = await planGuaranteeProgress(db, tx, convId, input); write(); });
}
export const SUBSCRIPTION_OPS_COLLECTION = 'sanad_subscription_ops';
export async function extendSubscription(db: Firestore, convId: string, input: {
  days?: number; kind: 'extension_manual' | 'guarantee2'; by: string; reasonAr?: string; nowMs: number; opId?: string;
}): Promise<Subscription> {
  return db.runTransaction(async tx => {
    const ref = subscriptionRef(db, convId), sub = (await tx.get(ref)).data() as Subscription | undefined;
    // A retried request (lost response) must not grant the days twice: the first commit recorded its id.
    const opRef = input.opId ? db.collection(SUBSCRIPTION_OPS_COLLECTION).doc(`${convId}_${input.opId}`) : null;
    if (opRef && (await tx.get(opRef)).exists) { if (!sub) throw new Error('not_active'); return sub; }
    if (!sub || sub.status !== 'active') throw new Error('not_active');
    if (sub.pendingActivationId) throw new Error('other_activation_pending');
    if (input.kind === 'guarantee2' && sub.flags.guarantee2 !== 'due') throw new Error('guarantee2_not_due');
    const days = input.days ?? (input.kind === 'guarantee2' ? 30 : NaN);
    const next = appendFreePeriod(sub, { ...input, days });
    if (input.kind === 'guarantee2') next.flags.guarantee2 = 'granted';
    if (opRef) tx.create(opRef, { convId, kind: input.kind, days, by: input.by, atMs: input.nowMs });
    tx.set(ref, next); return next;
  });
}
