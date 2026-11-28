import type { Firestore } from 'firebase-admin/firestore';
import { FUNNEL_LIMITS } from './types';
import { DEFAULT_FREE_PREVIEW_LIMITS, type FreePreviewLimits } from '../plans/types';

export const SANAD_PREVIEWS_COLLECTION = 'sanad_previews';
interface Identity { numberHash: string; convId: string }
interface Attempt extends Identity { replacement: boolean; nowMs: number }
type ClaimResult = { ok: true } | { ok: false; reason: 'used' | 'attempts' | 'replacements' };

function refFor(db: Firestore, { numberHash, convId }: Identity) {
  if (![numberHash, convId].every((id) => /^[A-Za-z0-9_-]{16,128}$/.test(id))) throw new Error('Invalid Sanad preview identity');
  return db.collection(SANAD_PREVIEWS_COLLECTION).doc(numberHash);
}

export async function previewAvailability(db: Firestore, input: Identity): Promise<'available' | 'mine' | 'used'> {
  const snap = await refFor(db, input).get();
  if (!snap.exists) return 'available';
  const data = snap.data()!;
  return data.convId === input.convId && data.status === 'claimed' ? 'mine' : 'used';
}

export async function claimExtractionAttempt(db: Firestore, input: Attempt, limits: FreePreviewLimits = DEFAULT_FREE_PREVIEW_LIMITS): Promise<ClaimResult> {
  const ref = refFor(db, input);
  return db.runTransaction(async (tx): Promise<ClaimResult> => {
    const snap = await tx.get(ref);
    const { convId, replacement, nowMs } = input;
    if (!snap.exists) {
      if (replacement && limits.maxReplacementUploads === 0) return { ok: false, reason: 'replacements' };
      tx.create(ref, { convId, status: 'claimed', attempts: 1, replacements: replacement ? 1 : 0,
        vacancyIds: [], claimedAtMs: nowMs, updatedAtMs: nowMs });
      return { ok: true };
    }
    const data = snap.data()!;
    if (data.convId !== convId || data.status !== 'claimed') return { ok: false, reason: 'used' };
    if (data.attempts >= limits.maxExtractionAttempts) return { ok: false, reason: 'attempts' };
    if (replacement && data.replacements >= limits.maxReplacementUploads) return { ok: false, reason: 'replacements' };
    tx.update(ref, { attempts: data.attempts + 1, replacements: data.replacements + (replacement ? 1 : 0), updatedAtMs: nowMs });
    return { ok: true };
  });
}

export async function releaseExtractionAttempt(db: Firestore, input: Attempt): Promise<void> {
  const ref = refFor(db, input);
  await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (data?.convId !== input.convId || data.status !== 'claimed') return;
    tx.update(ref, { attempts: Math.max(0, data.attempts - 1),
      replacements: Math.max(0, data.replacements - (input.replacement ? 1 : 0)), updatedAtMs: input.nowMs });
  });
}

export async function markPreviewUsed(db: Firestore, input: Identity & {
  status: 'shown' | 'none'; vacancyIds: string[]; nowMs: number;
}): Promise<boolean> {
  const ref = refFor(db, input);
  return db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (data?.convId === input.convId && (data.status === 'shown' || data.status === 'none')) return true;
    if (data?.convId !== input.convId || data.status !== 'claimed') return false;
    tx.update(ref, { status: input.status, vacancyIds: input.vacancyIds.slice(0, FUNNEL_LIMITS.previewItems),
      shownAtMs: input.nowMs, updatedAtMs: input.nowMs });
    return true;
  });
}
