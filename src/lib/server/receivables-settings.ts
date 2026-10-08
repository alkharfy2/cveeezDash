import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { DEFAULT_WRITE_OFF_MS } from '@/lib/receivables-policy';

export interface ReceivablesSettings {
  writeOffBefore: Timestamp;
  monthlyClose: boolean;
}
let cache: { at: number; value: ReceivablesSettings } | null = null;
export function clearReceivablesSettingsCache() { cache = null; }
export async function getReceivablesSettings(): Promise<ReceivablesSettings> {
  if (cache && Date.now() - cache.at < 60_000) return cache.value;
  const snap = await getAdminDb().collection('settings').doc('receivables').get();
  const data = snap.data();
  const value = {
    writeOffBefore: data?.writeOffBefore instanceof Timestamp
      ? data.writeOffBefore : Timestamp.fromMillis(DEFAULT_WRITE_OFF_MS),
    monthlyClose: typeof data?.monthlyClose === 'boolean' ? data.monthlyClose : true,
  };
  cache = { at: Date.now(), value };
  return value;
}

// القفلة بتجمّد الإجمالي في مستند منفصل، من غير ما نلمس أي مهمة.
export async function getFrozenReceivablesTotal(cutoff: Timestamp, uid: string): Promise<number> {
  const db = getAdminDb();
  const ref = db.collection('receivable_closes').doc(String(cutoff.toMillis()));
  const existing = await ref.get();
  if (existing.exists) return Number(existing.data()?.total || 0);
  const tasks = await db.collection('tasks').where('paymentStatus', 'in', ['unpaid', 'partial']).get();
  let total = 0;
  for (const doc of tasks.docs) {
    const t = doc.data();
    const date = t.taskDate || t.createdAt;
    if (t.status === 'cancelled' || !date?.toMillis || date.toMillis() >= cutoff.toMillis()) continue;
    total += Math.max(0, t.financialRemaining ?? ((t.financialTotal || 0) - (t.financialPaid || 0)));
  }
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.exists) return Number(snap.data()?.total || 0);
    tx.set(ref, { writeOffBefore: cutoff, total, closedAt: Timestamp.now(), closedBy: uid });
    return total;
  });
}
