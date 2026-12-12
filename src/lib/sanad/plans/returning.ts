import type { Firestore, Transaction } from 'firebase-admin/firestore';
import type { Subscription } from './types';

/** #107: only stored, real paid Sanad evidence qualifies. Staff input is never evidence. */
export async function returningBuyerEligible(db: Firestore, sub: Subscription | undefined,
  gatewayConversationId: string | null, nowMs: number, tx?: Transaction, excludeActivationId?: string): Promise<boolean> {
  if (sub && !sub.test && Array.isArray(sub.periods) && sub.periods.some(p => (p.kind === 'new' || p.kind === 'renewal')
    && p.activationId && p.activationId !== excludeActivationId && typeof p.priceEgp === 'number' && p.priceEgp > 0
    && p.startMs < nowMs && p.endMs > p.startMs)) return true;
  if (!gatewayConversationId) return false;
  // Single-field index; legacy-sale fallback when a subscription has lost its period ledger.
  const query = db.collection('sales').where('conversationId', '==', gatewayConversationId);
  const sales = await (tx ? tx.get(query) : query.get());
  return sales.docs.some(doc => {
    const s = doc.data(), at = typeof s.createdAt?.toMillis === 'function' ? s.createdAt.toMillis() : null;
    return typeof s.sanad?.activationId === 'string' && s.sanad.activationId !== excludeActivationId
      && typeof s.sanad.planId === 'string' && s.packageId === s.sanad.planId
      && s.paymentStatus === 'paid' && s.currency === 'EGP' && typeof s.finalAmount === 'number' && s.finalAmount > 0
      && typeof at === 'number' && at < nowMs;
  });
}
