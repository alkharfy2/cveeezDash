import { Timestamp, type Firestore, type Query } from 'firebase-admin/firestore';
import { businessStartOfDayMsForYmd, businessYmd } from '../../tz';
import { nextYmd } from '../../kpi/cycle';
import { compareTarget, type ReconcileReport } from '../reconcile';

export const ledgerEpoch = Timestamp.fromMillis(businessStartOfDayMsForYmd('2026-10-01'));
export function previousCairoDay(now = Date.now()): string { return nextYmd(businessYmd(now), -1); }
// Paginate all bounded queries; never silently truncate a reconciliation.
export async function scanQuery(q: Query, visit: (doc: FirebaseFirestore.QueryDocumentSnapshot) => void | Promise<void>): Promise<void> {
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  for (;;) {
    const page = await (cursor ? q.startAfter(cursor) : q).limit(300).get();
    for (const doc of page.docs) await visit(doc);
    if (page.size < 300) return;
    cursor = page.docs[page.docs.length - 1];
  }
}
export async function reconcileLedger(db: Firestore, date: string): Promise<ReconcileReport> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '2026-10-01' || nextYmd(date, 0) !== date) throw new Error('Invalid ledger day');
  const start = Timestamp.fromMillis(businessStartOfDayMsForYmd(date));
  const end = Timestamp.fromMillis(businessStartOfDayMsForYmd(nextYmd(date)));
  const targets = { task: new Set<string>(), order: new Set<string>() };
  await scanQuery(db.collection('money_allocations').where('allocatedAt', '>=', start).where('allocatedAt', '<', end).orderBy('allocatedAt'), d => {
    const target = d.data().target;
    if (target?.type === 'task' || target?.type === 'order') targets[target.type as 'task' | 'order'].add(target.id);
  });
  // Include created docs too: browser quick-create must be visible on its first day.
  for (const type of ['task', 'order'] as const) for (const field of ['updatedAt', 'createdAt']) {
    await scanQuery(db.collection(type === 'task' ? 'tasks' : 'orders').where(field, '>=', start).where(field, '<', end).orderBy(field), d => { targets[type].add(d.id); });
  }
  const report: ReconcileReport = { date, mismatches: [], touched: targets.task.size + targets.order.size };
  for (const type of ['task', 'order'] as const) {
    const ids = [...targets[type]];
    for (let i = 0; i < ids.length; i += 30) {
      const chunk = ids.slice(i, i + 30);
      const sums = new Map<string, number>();
      await scanQuery(db.collection('money_allocations').where('target.type', '==', type).where('target.id', 'in', chunk).where('allocatedAt', '>=', ledgerEpoch).orderBy('allocatedAt'), d => {
        const a = d.data();
        sums.set(a.target.id, (sums.get(a.target.id) || 0) + Number(a.amount));
      });
      const docs = await db.getAll(...chunk.map(id => db.collection(type === 'task' ? 'tasks' : 'orders').doc(id)));
      for (const doc of docs) {
        const data = doc.data();
        const expected = Number(type === 'task' ? data?.financialPaid : data?.collectedVerified) || 0;
        const mismatch = compareTarget(type, doc.id, expected, sums.get(doc.id) || 0);
        if (mismatch) report.mismatches.push({ ...mismatch, ...(!doc.exists ? { likelyCause: 'target_missing' } : {}) });
      }
    }
  }
  await db.collection('ledger_reconciliation').doc(date).set(report);
  return report;
}
