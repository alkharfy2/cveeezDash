import { Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { dayKey, decideSendSlot, LIMITS_COLLECTION, HEALTH_COLLECTION, type SendSlotParams } from '@/lib/gateway/gateway-autosend';

/** Only a positively identified provider halt may be scoped to proactive traffic. Unknown,
 * legacy, manual and changed failure halts remain closed. The shared health document is never edited. */
export function sanadHealthUntil(health: DocumentData | null | undefined): number {
  const proof = health?.reachoutHold;
  if (proof && proof.untilMs === health?.haltedUntilMs && Number.isFinite(proof.priorUntilMs)
    && proof.lastFailureAtMs === (health?.lastFailureAtMs ?? null) && proof.haltedByKind === (health?.haltedByKind ?? null)
    && (health?.consecutiveFailures ?? 0) < 3) return proof.priorUntilMs;
  return health?.haltedUntilMs ?? 0;
}
/** Reuse the shared pure decision and SAME transactional counters/caps/pacing. Only provider
 * provenance changes the health input; this path is used for replies and the Sanad half-open probe. */
export async function claimRestrictionSlot(db: Firestore, params: SendSlotParams) {
  const nowMs = params.nowMs ?? Date.now(), ref = db.doc(`${LIMITS_COLLECTION}/${params.session}_${dayKey(new Date(nowMs))}`);
  try {
    return await db.runTransaction(async tx => {
      const [day, health] = await tx.getAll(ref, db.doc(`${HEALTH_COLLECTION}/${params.session}`));
      const data = health.data() ?? {};
      const decision = decideSendSlot({ day: day.data() ?? {}, health: { ...data, haltedUntilMs: sanadHealthUntil(data) } }, params, nowMs);
      if (decision.allowed) tx.set(ref, { ...decision.patch, updatedAt: Timestamp.fromMillis(decision.patch.updatedAt) }, { merge: true });
      return { allowed: decision.allowed, reason: decision.reason };
    });
  } catch { return { allowed: false, reason: 'limit_check_error' }; }
}
