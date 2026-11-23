import type { Firestore, Transaction, DocumentReference } from 'firebase-admin/firestore';
import { ALLOC_COL, type EmployerLedger } from './types';
import { scopedKey } from './keys';
import { pruneEmployer } from './decisions';

export const emptyEmployerLedger = (): EmployerLedger => ({ roles: {}, applied: {} });
/** Target wins duplicate entries; identity merges retain every distinct reservation/application. */
export function mergeEmployerLedgers(source: EmployerLedger, target: EmployerLedger, nowMs?: number): EmployerLedger {
  const roles: EmployerLedger['roles'] = {}, applied: EmployerLedger['applied'] = {};
  for (const role of new Set([...Object.keys(source.roles), ...Object.keys(target.roles)])) {
    roles[role] = [...new Map([...(source.roles[role] ?? []), ...(target.roles[role] ?? [])].map(e => [e.allocId, e])).values()]
      .sort((a, b) => a.atMs - b.atMs || a.allocId.localeCompare(b.allocId));
  }
  for (const key of new Set([...Object.keys(source.applied), ...Object.keys(target.applied)])) {
    const a = source.applied[key], b = target.applied[key];
    const times = [a?.lastAtMs, b?.lastAtMs].filter((v): v is number => v != null);
    applied[key] = { lastAtMs: times.length ? Math.max(...times) : null,
      activeAllocIds: [...new Set([...(a?.activeAllocIds ?? []), ...(b?.activeAllocIds ?? [])])] };
  }
  return nowMs === undefined ? { roles, applied } : pruneEmployer({ roles, applied }, nowMs);
}
/** Reads only until the caller invokes the closure, preserving upsertPosting's read-before-write order. */
export async function planEmployerLedgerMerge(db: Firestore, tx: Transaction, sourceIds: string[], targetId: string, nowMs: number): Promise<() => void> {
  if (!sourceIds.length) return () => {};
  const plans: { targetRef: DocumentReference; sources: DocumentReference[]; merged: EmployerLedger }[] = [];
  for (const scope of ['live', 'test'] as const) {
    const targetRef = db.doc(`${ALLOC_COL.employer}/${scopedKey(scope, targetId)}`);
    const sources = sourceIds.map(id => db.doc(`${ALLOC_COL.employer}/${scopedKey(scope, id)}`));
    const snaps = await tx.getAll(targetRef, ...sources);
    let merged = (snaps[0].data() as EmployerLedger | undefined) ?? emptyEmployerLedger();
    for (const snap of snaps.slice(1)) merged = mergeEmployerLedgers((snap.data() as EmployerLedger | undefined) ?? emptyEmployerLedger(), merged, nowMs);
    plans.push({ targetRef, sources, merged });
  }
  return () => {
    for (const p of plans) {
      tx.set(p.targetRef, p.merged);
      for (const ref of p.sources) tx.set(ref, { mergedInto: targetId, roles: {}, applied: {} });
    }
  };
}
