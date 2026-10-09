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
