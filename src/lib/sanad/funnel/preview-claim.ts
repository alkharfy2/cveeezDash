import { createHash } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { FUNNEL_LIMITS } from './types';
import { DEFAULT_FREE_PREVIEW_LIMITS, type FreePreviewLimits } from '../plans/types';

export const SANAD_PREVIEWS_COLLECTION = 'sanad_previews';
interface Identity { numberHash: string; convId: string }
interface Attempt extends Identity { replacement: boolean; nowMs: number; attemptKey?: string; leaseOwner?: string }

export const extractionAttemptKey = (turnId: string, index: number) => createHash('sha256').update(`${turnId}:${index}`).digest('hex');
async function assertAttemptLease(db: Firestore, tx: Transaction, input: Attempt): Promise<void> {
  if (!input.leaseOwner) return;
  const conversation = (await tx.get(db.collection('sanad_conversations').doc(input.convId))).data();
  if (conversation?.lease?.owner !== input.leaseOwner || conversation.lease.untilMs <= input.nowMs) throw new Error('Stale extraction lease');
}
type ClaimResult = { ok: true } | { ok: false; reason: 'used' | 'attempts' | 'replacements' };

function refFor(db: Firestore, { numberHash, convId }: Identity) {
  if (![numberHash, convId].every((id) => /^[A-Za-z0-9_-]{16,128}$/.test(id))) throw new Error('Invalid Sanad preview identity');
  return db.collection(SANAD_PREVIEWS_COLLECTION).doc(numberHash);
}

export async function previewAvailability(db: Firestore, input: Identity): Promise<'available' | 'mine' | 'used'> {
  const snap = await refFor(db, input).get();
  if (!snap.exists) return 'available';
  const data = snap.data()!;
  // Legacy 'none' documents (written before the B3 fix) never really consumed the preview either.
  return data.convId === input.convId && (data.status === 'claimed' || data.status === 'none') ? 'mine' : 'used';
}

export async function claimExtractionAttempt(db: Firestore, input: Attempt, limits: FreePreviewLimits = DEFAULT_FREE_PREVIEW_LIMITS): Promise<ClaimResult> {
  const ref = refFor(db, input);
  return db.runTransaction(async (tx): Promise<ClaimResult> => {
    await assertAttemptLease(db, tx, input);
    const snap = await tx.get(ref);
    const { convId, replacement, nowMs } = input;
    if (!snap.exists) {
      if (replacement && limits.maxReplacementUploads === 0) return { ok: false, reason: 'replacements' };
      tx.create(ref, { convId, status: 'claimed', attempts: 1, replacements: replacement ? 1 : 0,
        ...(input.attemptKey ? { attemptKeys: [input.attemptKey] } : {}),
        vacancyIds: [], claimedAtMs: nowMs, updatedAtMs: nowMs });
      return { ok: true };
    }
    const data = snap.data()!;
    if (data.convId !== convId || (data.status !== 'claimed' && data.status !== 'none')) return { ok: false, reason: 'used' };
    if (input.attemptKey && (data.attemptKeys ?? []).includes(input.attemptKey)) return { ok: true };
    if (data.attempts >= limits.maxExtractionAttempts) return { ok: false, reason: 'attempts' };
    if (replacement && data.replacements >= limits.maxReplacementUploads) return { ok: false, reason: 'replacements' };
    // A legacy 'none' document is revived to 'claimed' (B3: 'none' never consumed the preview).
    tx.update(ref, { ...(data.status === 'none' ? { status: 'claimed' } : {}),
      ...(input.attemptKey ? { attemptKeys: [...(data.attemptKeys ?? []), input.attemptKey] } : {}),
      attempts: data.attempts + 1, replacements: data.replacements + (replacement ? 1 : 0), updatedAtMs: nowMs });
    return { ok: true };
  });
}

export async function releaseExtractionAttempt(db: Firestore, input: Attempt): Promise<void> {
  const ref = refFor(db, input);
  await db.runTransaction(async (tx) => {
    await assertAttemptLease(db, tx, input);
    const data = (await tx.get(ref)).data();
    if (data?.convId !== input.convId || data.status !== 'claimed') return;
    if (input.attemptKey && !(data.attemptKeys ?? []).includes(input.attemptKey)) return;
    tx.update(ref, { attempts: Math.max(0, data.attempts - 1),
      ...(input.attemptKey ? { attemptKeys: data.attemptKeys.filter((key: string) => key !== input.attemptKey) } : {}),
      replacements: Math.max(0, data.replacements - (input.replacement ? 1 : 0)), updatedAtMs: input.nowMs });
  });
}

export interface PreviewDelivery { convId: string; preview?: { numberHash: string; vacancyIds: string[] } }
/** Called in the acknowledgement/dispatch transaction; a superseded entry cannot consume a claim. */
export async function recordPreviewDelivery(db: Firestore, tx: Transaction, entryId: string, entry: PreviewDelivery, atMs: number): Promise<void> {
  if (!entry.preview) return;
  const ref = refFor(db, { convId: entry.convId, numberHash: entry.preview.numberHash });
  const data = (await tx.get(ref)).data();
  if (data?.convId !== entry.convId || data.status !== 'claimed' || data.pendingEntryId !== entryId) return;
  tx.update(ref, { status: 'shown', vacancyIds: entry.preview.vacancyIds.slice(0, FUNNEL_LIMITS.previewItems), shownAtMs: atMs, updatedAtMs: atMs });
}

export async function previewDeliveryFailed(db: Firestore, input: Identity): Promise<boolean> {
  const data = (await refFor(db, input).get()).data();
  if (data?.convId !== input.convId || data.status !== 'claimed' || !data.pendingEntryId) return false;
  const entry = (await db.collection('sanad_outbox').doc(data.pendingEntryId).get()).data();
  return !!entry && ['cancelled', 'denied', 'failed'].includes(entry.status);
}

export async function markPreviewUsed(db: Firestore, input: Identity & {
  status: 'shown' | 'none'; vacancyIds: string[]; nowMs: number;
}): Promise<boolean> {
  const ref = refFor(db, input);
  return db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (data?.convId === input.convId && data.status === 'shown') return true;
    if (data?.convId !== input.convId || (data.status !== 'claimed' && data.status !== 'none')) return false;
    // B3 (rule change, flagged for owner ratification in the audit report): a preview that found
    // NOTHING must not burn the number's one free preview — the promise is "3 real matching jobs".
    // Only a 'shown' preview consumes it. A 'none' result is recorded for observability and the
    // claim stays open so the same conversation can retry when supply improves.
    if (input.status === 'none') {
      tx.update(ref, { status: 'claimed', lastNoneAtMs: input.nowMs, noneCount: (typeof data.noneCount === 'number' ? data.noneCount : 0) + 1,
        updatedAtMs: input.nowMs });
      return true;
    }
    tx.update(ref, { status: input.status, vacancyIds: input.vacancyIds.slice(0, FUNNEL_LIMITS.previewItems),
      shownAtMs: input.nowMs, updatedAtMs: input.nowMs });
    return true;
  });
}
