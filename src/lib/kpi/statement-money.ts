import type { DocumentData } from 'firebase-admin/firestore';

export function moneyMillis(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return Date.parse(v);
  return v && typeof (v as { toMillis?: unknown }).toMillis === 'function'
    ? (v as { toMillis(): number }).toMillis() : NaN;
}
export type Rows = { docs: { id: string; data(): DocumentData }[] };
export type SaleRelated = { kind: 'task' | 'order'; id: string; uid: string; date: number; amount: number };
export type SaleLine = { id: string; kind: 'task' | 'order'; source: string; uid: string; date: number; customer: string; amount: number; flags: string[]; related?: SaleRelated[]; counted: boolean; decision: 'include' | 'exclude' | null; note: string };
type SavedSaleLine = Omit<SaleLine, 'flags'> & { flags?: string[] };
export type SaleReview = { uid: string; kind: string; id: string; decision: 'include' | 'exclude'; note?: string };
export const saleKey = (line: { uid: string; kind: string; id: string }) => JSON.stringify([line.uid, line.kind, line.id]);
export const SALE_FLAG_LABELS: Record<string, string> = {
  duplicate_customer_amount: 'نفس العميل ونفس المبلغ أكتر من مرة',
  cross_source_duplicate: 'نفس العميل والمبلغ في مهمة وطلب خلال 72 ساعة',
  paid_exceeds_total: 'المدفوع أكبر من سعر المهمة — احتمال دفعة اتحسبت مرتين',
};
export function statementDuplicates(tasks: Rows, orders: Rows, b: { startMs: number; endMs: number }) {
  const suspiciousTasks = new Set<string>();
  const suspiciousOrders = new Set<string>();
  const relatedTasks = new Map<string, SaleRelated[]>();
  const relatedOrders = new Map<string, SaleRelated[]>();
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
        suspiciousTasks.add(t.id);
        suspiciousOrders.add(o.id);
        relatedTasks.set(t.id, [...(relatedTasks.get(t.id) ?? []), { kind: 'order', id: o.id, uid: order.closerUid ?? '', date: Math.min(...payments.map((p: DocumentData) => moneyMillis(p.verifiedAt))), amount }]);
        relatedOrders.set(o.id, [...(relatedOrders.get(o.id) ?? []), { kind: 'task', id: t.id, uid: task.moderatorId ?? '', date: moneyMillis(task.createdAt), amount: Number(task.financialPaid) }]);
      }
    }
  }
  return { suspiciousTasks, suspiciousOrders, relatedTasks, relatedOrders };
}
export function taskCollected(t: DocumentData) {
  return t.status === 'cancelled' ? 0 : Math.max(0, Number(t.financialPaid) || 0);
}
export function orderCollected(o: DocumentData, startMs: number, endMs: number) {
  if (o.status === 'cancelled') return 0;
  return (o.payments ?? []).reduce((sum: number, p: DocumentData) => sum +
    (p.verified && moneyMillis(p.verifiedAt) >= startMs && moneyMillis(p.verifiedAt) < endMs ? Number(p.amount) || 0 : 0), 0) as number;
}
export function statementCollected(tasks: Rows, orders: Rows, bounds: { startMs: number; endMs: number }, uid?: string, duplicateBounds = bounds, reviews: SaleReview[] = []) {
  return collectedSaleLines(reviewedSaleLines(saleLines(tasks, orders, duplicateBounds), reviews), uid, bounds, orders);
}

// Build the cycle evidence before projecting to an employee or day. A projection must
// not lose the other half of a suspicious pair.
export function saleLines(tasks: Rows, orders: Rows, bounds: { startMs: number; endMs: number }): SaleLine[] {
  const within = (v: unknown) => moneyMillis(v) >= bounds.startMs && moneyMillis(v) < bounds.endMs;
  const { suspiciousTasks, suspiciousOrders, relatedTasks, relatedOrders } = statementDuplicates(tasks, orders, bounds);
  const lines: SaleLine[] = [];
  for (const doc of tasks.docs) {
    const t = doc.data(), amount = taskCollected(t);
    if (!within(t.createdAt) || amount <= 0) continue;
    const flags = suspiciousTasks.has(doc.id) ? ['cross_source_duplicate'] : [];
    if (Number(t.financialTotal) > 0 && Number(t.financialPaid) > Number(t.financialTotal)) flags.push('paid_exceeds_total');
    // QuickCreate does not persist a creation-source marker. Do not guess from
    // hasUnlinkedPayment: the regular form and unlink-payment write it too.
    lines.push({ id: doc.id, kind: 'task', source: 'tasks', uid: t.moderatorId ?? '', date: moneyMillis(t.createdAt), customer: t.clientName || t.clientPhone || t.clientId || t.conversationId || '', amount, flags, counted: false, decision: null, note: '' });
  }
  for (const doc of orders.docs) {
    const o = doc.data(), amount = orderCollected(o, bounds.startMs, bounds.endMs);
    if (amount <= 0) continue;
    const date = Math.min(...(o.payments ?? []).filter((p: DocumentData) => p.verified && within(p.verifiedAt)).map((p: DocumentData) => moneyMillis(p.verifiedAt)));
    lines.push({ id: doc.id, kind: 'order', source: 'orders', uid: o.closerUid ?? '', date, customer: o.customer?.name || o.customer?.phone || '', amount, flags: suspiciousOrders.has(doc.id) ? ['cross_source_duplicate'] : [], counted: false, decision: null, note: '' });
  }
  const phone = (v: unknown) => String(v ?? '').replace(/[^0-9]/g, '').replace(/^00/, '').replace(/^20(?=1\d{9}$)/, '0');
  const signatures = new Map<string, SaleLine[]>();
  const data = new Map([...tasks.docs.map(d => ['task/' + d.id, d.data()] as const), ...orders.docs.map(d => ['order/' + d.id, d.data()] as const)]);
  for (const line of lines) {
    const row = data.get(line.kind + '/' + line.id)!;
    const customer = phone(line.kind === 'task' ? row.clientPhone : row.customer?.phone) || (line.kind === 'task' && row.clientId ? 'client:' + row.clientId : '');
    if (!customer) continue;
    const key = customer + '__' + line.amount;
    signatures.set(key, [...(signatures.get(key) ?? []), line]);
  }
  for (const line of lines) {
    const related = (line.kind === 'task' ? relatedTasks : relatedOrders).get(line.id);
    if (related) line.related = related;
  }
  for (const group of signatures.values()) if (group.length > 1) for (const line of group) {
    line.flags.push('duplicate_customer_amount');
    const partners = group.filter(other => other !== line).map(({ kind, id, uid, date, amount }) => ({ kind, id, uid, date, amount }));
    line.related = [...new Map([...(line.related ?? []), ...partners].map(other => [saleKey(other), other])).values()];
  }
  return reviewedSaleLines(lines, []);
}
export function reviewedSaleLines(lines: SavedSaleLine[], reviews: SaleReview[]): SaleLine[] {
  const decisions = new Map(reviews.map(r => [saleKey(r), r]));
  return lines.map(line => {
    const review = decisions.get(saleKey(line));
    const flags = line.flags ?? [];
    return { ...line, flags, decision: review?.decision ?? null, note: review?.note ?? '', counted: flags.length === 0 || review?.decision === 'include' };
  });
}
export function assertSalesReviewed(lines: SavedSaleLine[]) {
  const count = lines.filter(line => (line.flags ?? []).length > 0 && !line.decision).length;
  if (count) throw new RangeError('فيه ' + count + ' بيعة مشكوك فيها محتاجة قرارك قبل الاعتماد');
}
export function collectedSaleLines(lines: SaleLine[], uid?: string, bounds?: { startMs: number; endMs: number }, orders?: Rows) {
  return lines.reduce((sum, line) => {
    if (!line.counted || (uid && line.uid !== uid)) return sum;
    if (!bounds) return sum + line.amount;
    if (line.kind === 'order' && orders) {
      const order = orders.docs.find(d => d.id === line.id);
      return sum + (order ? orderCollected(order.data(), bounds.startMs, bounds.endMs) : 0);
    }
    return sum + (line.date >= bounds.startMs && line.date < bounds.endMs ? line.amount : 0);
  }, 0);
}
