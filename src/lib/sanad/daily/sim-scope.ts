import type { Firestore } from 'firebase-admin/firestore';

/** Explicit staff runs alone bypass daily.enabled and clock windows. Gateway ticks never do. */
export async function dailySimScope(db: Firestore, onlyConvId?: string): Promise<boolean> {
  if (!onlyConvId) return false;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(onlyConvId)) throw new Error('Invalid simulator identity');
  const conv = (await db.doc(`sanad_conversations/${onlyConvId}`).get()).data();
  if (conv?.transport !== 'sim') throw new Error('Not a simulator conversation');
  return true;
}
