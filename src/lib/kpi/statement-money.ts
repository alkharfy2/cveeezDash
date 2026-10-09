import type { DocumentData } from 'firebase-admin/firestore';

export function moneyMillis(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return Date.parse(v);
  return v && typeof (v as { toMillis?: unknown }).toMillis === 'function'
    ? (v as { toMillis(): number }).toMillis() : NaN;
}
type Rows = { docs: { id: string; data(): DocumentData }[] };
export function statementDuplicates(tasks: Rows, orders: Rows, b: { startMs: number; endMs: number }) {
  const excludedTasks = new Set<string>();
  const duplicateOrders = new Set<string>();
  const phone = (v: unknown) => String(v ?? '').replace(/[^0-9]/g, '').replace(/^00/, '').replace(/^20(?=1\d{9}$)/, '0');
  for (const t of tasks.docs) {
    const task = t.data();
    const customer = phone(task.clientPhone);
    if (!customer || task.status === 'cancelled' || !(Number(task.financialPaid) > 0)) {
      continue;
    }
    for (const o of orders.docs) {
      const order = o.data();
      const payments = (order.payments ?? []).filter((p: DocumentData) => p.verified && moneyMillis(p.verifiedAt) >= b.startMs && moneyMillis(p.verifiedAt) < b.endMs);
      const amount = payments.reduce((sum: number, p: DocumentData) => sum + (Number(p.amount) || 0), 0);
      if (customer === phone(order.customer?.phone) && Number(task.financialPaid) === amount && payments.some((p: DocumentData) => Math.abs(moneyMillis(task.createdAt) - moneyMillis(p.verifiedAt)) <= 72 * 60 * 60 * 1000)) {
        excludedTasks.add(t.id);
        duplicateOrders.add(o.id);
      }
    }
  }
  return { excludedTasks, duplicateOrders };
}
export function taskCollected(t: DocumentData) {
  return t.status === 'cancelled' ? 0 : Math.max(0, Number(t.financialPaid) || 0);
}
export function orderCollected(o: DocumentData, startMs: number, endMs: number) {
  if (o.status === 'cancelled') return 0;
  return (o.payments ?? []).reduce((sum: number, p: DocumentData) => sum +
    (p.verified && moneyMillis(p.verifiedAt) >= startMs && moneyMillis(p.verifiedAt) < endMs ? Number(p.amount) || 0 : 0), 0) as number;
}
export function statementCollected(tasks: Rows, orders: Rows, bounds: { startMs: number; endMs: number }, uid?: string, duplicateBounds = bounds) {
  const { excludedTasks } = statementDuplicates(tasks, orders, duplicateBounds);
  return tasks.docs.reduce((sum, d) => {
    const t = d.data();
    return sum + (!excludedTasks.has(d.id) && (!uid || t.moderatorId === uid) &&
      moneyMillis(t.createdAt) >= bounds.startMs && moneyMillis(t.createdAt) < bounds.endMs ? taskCollected(t) : 0);
  }, 0) + orders.docs.reduce((sum, d) => {
    const o = d.data();
    return sum + (!uid || o.closerUid === uid ? orderCollected(o, bounds.startMs, bounds.endMs) : 0);
  }, 0);
}