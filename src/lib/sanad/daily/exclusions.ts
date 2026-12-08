import type { Firestore } from 'firebase-admin/firestore';
import { releaseAllocation } from '../alloc/ledger';
import type { Allocation } from '../alloc/types';
import type { Digest } from './types';

/** Published numbering is immutable. Translation's unpublished empty skip is the only
 * existing same-day recovery; its unoffered reservations retain the #85 ack deadline. */
export async function releaseDigestExclusions(db: Firestore, digestId: string, nowMs: number, includeTest = false) {
  const d = (await db.doc(`sanad_digests/${digestId}`).get()).data() as Digest | undefined;
  if (!d || !['built', 'skipped'].includes(d.status) || (d.status === 'skipped' && d.reason === 'awaiting_translation')
    || (d.turnCommittedAtMs == null && !(d.items ?? []).length && d.awaitingTranslation)) return;
  // An allocation page can split one customer's rows. Re-read the whole bounded
  // holding set so later rows aren't lost to the digest loop's visited-customer guard.
  // The ledger caps outstanding reservations at ten per customer/day/scope.
  const rows = await db.collection('sanad_allocations').where('convId', '==', d.convId)
    .where('digestYmd', '==', d.ymd).where('state', '==', 'reserved').limit(100).get();
  for (const row of rows.docs) {
    const a = row.data() as Allocation;
    if (a.state !== 'reserved' || (a.scope === 'test' && !includeTest) || a.convId !== d.convId || a.digestYmd !== d.ymd
      || (d.status === 'built' && (d.items ?? []).some(i => i.allocId === a.allocId && i.applicationId === a.applicationId))) continue;
    const record = (await db.doc(`sanad_tailored/${a.applicationId}`).get()).data();
    const reason = d.status === 'skipped' ? d.reason ?? 'digest_skipped'
      : [record?.status ?? 'not_prepared', ...(record?.reasons ?? [])].filter((s: unknown) => typeof s === 'string' && /^[a-z_]{1,80}$/.test(s)).slice(0, 5).join(':');
    await releaseAllocation(db, a.allocId, { reason: 'digest_excluded', by: 'daily-digest', atMs: nowMs,
      applicationId: a.applicationId, digestExclusion: { digestId, reason } });
  }
}
