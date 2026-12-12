import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { replyHealthUntil as sanadHealthUntil } from '@/lib/gateway/waha-timelock';
import { dayKey, decideSendSlot, LIMITS_COLLECTION, HEALTH_COLLECTION, type SendSlotParams } from '@/lib/gateway/gateway-autosend';

export { sanadHealthUntil };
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
