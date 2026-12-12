import type { Firestore } from 'firebase-admin/firestore';
import { judgeFreshness } from './dates';
import { COL } from './store';

export const REVALIDATE_CAP = 5;
export const REVALIDATE_LOOKUP_CAP = 100;
export const REVALIDATE_INTERVAL_MS = 6 * 3_600_000;
export interface RevalidationPosting {
  id: string; sourceJobId: string; sourceUrl?: string | null;
  description: string; flags?: string[];
  title: string; employerName?: string | null; confidential?: boolean; publisher?: string | null;
  lastSeenMs: number;
}
/** Bounded reads and detail budget. Pending reservations/transport authorisations go first.
 * lastSeenMs advances only after successful detail storage, rotating the remaining recent pool.
 * Publication dates never advance. Legacy rows need no new field or backfill.
 */
export async function postingRevalidations(db: Firestore, source: string, nowMs: number,
  holidays: ReadonlySet<string>): Promise<RevalidationPosting[]> {
  const pending = await db.collection('sanad_allocations').where('state', 'in', ['reserved', 'authorised'])
    .where('sourcePostingId', '>=', `${source}__`).where('sourcePostingId', '<=', `${source}__\uf8ff`)
    .orderBy('sourcePostingId').limit(REVALIDATE_LOOKUP_CAP).get();
  const pendingIds = new Set<string>(pending.docs.map(d => d.data().sourcePostingId));
  const recent = await db.collection(COL.postings).where('source', '==', source)
    .where('disposition', 'in', ['kit', 'email_auto', 'email_needs_approval'])
    .where('lastSeenMs', '>=', nowMs - 10 * 86_400_000).orderBy('lastSeenMs')
    .limit(REVALIDATE_LOOKUP_CAP).get();
  // Keep parser-outage retries bounded without allowing old dropped/truncated rows
  // to fill the eligible candidate page forever. Both paths include legacy documents.
  const retries = await db.collection(COL.postings).where('source', '==', source).where('disposition', '==', 'hold')
    .where('flags', 'array-contains', 'parse_failed').where('lastSeenMs', '>=', nowMs - 10 * 86_400_000)
    .orderBy('lastSeenMs').limit(REVALIDATE_CAP).get();
  const rows = new Map(recent.docs.map(d => [d.id, d]));
  for (const snap of retries.docs) rows.set(snap.id, snap);
  const missing = [...pendingIds].filter(id => !rows.has(id));
  if (missing.length) for (const snap of await db.getAll(...missing.map(id => db.doc(`${COL.postings}/${id}`))))
    if (snap.exists) rows.set(snap.id, snap as FirebaseFirestore.QueryDocumentSnapshot);
  return [...rows.values()].flatMap(snap => {
    const p = snap.data();
    if (p.synthetic === true || p.source !== source || typeof p.sourceJobId !== 'string'
      || !(['kit', 'email_auto', 'email_needs_approval'].includes(p.disposition)
        || p.disposition === 'hold' && Array.isArray(p.flags) && p.flags.includes('parse_failed')) || p.closedAtMs != null
      || typeof p.lastSeenMs !== 'number' || nowMs - p.lastSeenMs < REVALIDATE_INTERVAL_MS
      || !judgeFreshness(p.earliestMs ?? null, nowMs, holidays).fresh) return [];
    return [{ ...p, id: snap.id } as RevalidationPosting];
  }).sort((a, b) => Number(pendingIds.has(b.id)) - Number(pendingIds.has(a.id))
    || a.lastSeenMs - b.lastSeenMs || a.id.localeCompare(b.id)).slice(0, REVALIDATE_CAP);
}
