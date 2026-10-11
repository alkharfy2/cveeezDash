import { businessYmd, businessStartOfDayMsForYmd } from '../tz';
import { roundMoney } from './logic';
export function dashboardMonths(now = new Date()) {
  const [year, month] = businessYmd(now.getTime()).split('-').map(Number);
  const boundary = (offset: number) => {
    const ymd = new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10);
    return new Date(businessStartOfDayMsForYmd(ymd));
  };
  return { start: boundary(-1), current: boundary(0), end: boundary(1) };
}
/**
 * What actually sells, from TASKS (most cveeez sales are tasks, not orders): one row per sold package — the task's
 * service types + language, e.g. «سيرة ذاتية (ATS) — عربي» or «… + تحسين بروفايل لينكدإن» — so a bundle's money is
 * counted once. Cancelled tasks are left out; «المدفوع» = collected so far, by task creation date like the statement.
 */
export function aggregateServiceMix(tasks: { createdAt?: unknown; status?: unknown; financialPaid?: unknown; services?: unknown }[], start: Date, end: Date) {
  const rows = new Map<string, { id: string; name: string; count: number; paid: number }>();
  for (const t of tasks) {
    const at = t.createdAt instanceof Date ? t.createdAt.getTime() : new Date(String(t.createdAt)).getTime();
    if (!(at >= start.getTime() && at < end.getTime()) || t.status === 'cancelled') continue;
    const services = (Array.isArray(t.services) ? t.services : []) as { type?: string; language?: string }[];
    const types = [...new Set(services.map(s => s.type).filter((x): x is string => !!x))].sort();
    const languages = [...new Set(services.map(s => s.language).filter((x): x is string => !!x))].sort();
    const name = types.length ? types.join(' + ') + (languages.length ? ' — ' + languages.join(' / ') : '') : 'من غير خدمة مسجّلة';
    const row = rows.get(name) || { id: name, name, count: 0, paid: 0 };
    row.count++;
    row.paid = roundMoney(row.paid + Math.max(0, Number(t.financialPaid) || 0));
    rows.set(name, row);
  }
  return [...rows.values()].sort((a, b) => b.count - a.count || b.paid - a.paid).slice(0, 15);
}
export function aggregateDashboard(orders: any[], start: Date, end: Date) {
  const inRange = (value: unknown) => { const at = new Date(String(value)).getTime(); return at >= start.getTime() && at < end.getTime(); };
  const selected = orders.filter(o => inRange(o.createdAt));
  const moderators = new Map<string, { uid: string; name: string; orders: number; value: number; collected: number }>();
  const items = new Map<string, { id: string; name: string; qty: number; value: number }>();
  for (const o of selected) {
    const row = moderators.get(o.closerUid) || { uid: o.closerUid, name: o.closerName || o.closerUid, orders: 0, value: 0, collected: 0 };
    row.orders++;
    row.value = roundMoney(row.value + (o.total || 0));
    row.collected = roundMoney(row.collected + (o.collectedVerified || 0));
    moderators.set(row.uid, row);
    for (const i of o.items || (o.service ? [{ name: o.service.packageName, catalogItemId: o.serviceCatalogItemId, qty: 1, unitPrice: o.subtotal }] : [])) {
      const id = i.catalogItemId || i.name;
      const item = items.get(id) || { id, name: i.name, qty: 0, value: 0 };
      item.qty += i.qty;
      item.value = roundMoney(item.value + i.qty * i.unitPrice);
      items.set(id, item);
    }
  }
  const verified = orders.reduce((sum, o) => sum + (o.payments || []).reduce((s: number, p: any) => s + (p.verifiedAt && inRange(p.verifiedAt) ? p.amount : 0), 0), 0);
  return {
    orders: selected.length,
    collected: roundMoney(verified),
    deposits: roundMoney(selected.reduce((sum, o) => sum + (o.deposit || 0), 0)),
    returns: orders.filter(o => o.status === 'returned' && inRange(o.returned?.at || o.updatedAt)).length,
    moderators: [...moderators.values()],
    items: [...items.values()].sort((a,b) => b.qty - a.qty).slice(0, 20)
  };
}
