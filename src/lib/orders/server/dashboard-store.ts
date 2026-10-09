import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { dashboardMonths, aggregateDashboard } from '../dashboard';
import { brandAccess } from './brand-common';
import { serialize } from './common';
import { listInventory } from './inventory-store';
export async function brandDashboard(brand: string, op: Operator) {
  await brandAccess(brand, op);
  const bounds = dashboardMonths();
  const db = getAdminDb();
  // Updated orders include payments/returns on older orders during this window.
  const [created, updated, lowStock] = await Promise.all([
    db.collection('orders').where('brandId', '==', brand).where('createdAt', '>=', bounds.start).where('createdAt', '<', bounds.end).orderBy('createdAt', 'desc').get(),
    db.collection('orders').where('brandId', '==', brand).where('updatedAt', '>=', bounds.start).where('updatedAt', '<', bounds.end).orderBy('updatedAt', 'desc').get(),
    listInventory(brand, op, true)
  ]);
  const unique = new Map([...created.docs, ...updated.docs].map(d => [d.id, serialize(d.data())]));
  const orders = [...unique.values()];
  return { current: aggregateDashboard(orders, bounds.current, bounds.end), previous: aggregateDashboard(orders, bounds.start, bounds.current), lowStock, bounds: { start: bounds.start.toISOString(), current: bounds.current.toISOString(), end: bounds.end.toISOString() } };
}
