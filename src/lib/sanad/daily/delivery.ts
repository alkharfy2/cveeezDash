import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { markDigestDelivered } from '../alloc/ledger';
import type { Digest } from './types';

/** Must run after the caller's other reads, before its writes. Delivery and its proof commit together. */
export async function recordDigestDelivery(db: Firestore, tx: Transaction, digestId: string, atMs: number): Promise<void> {
  const digest = (await tx.get(db.collection('sanad_digests').doc(digestId))).data() as Digest | undefined;
  if (!digest || digest.status !== 'built' || digest.deliveredAtMs !== undefined) return;
  await markDigestDelivered(db, digest.items.map(i => i.applicationId), { atMs, digestId, tx });
}
