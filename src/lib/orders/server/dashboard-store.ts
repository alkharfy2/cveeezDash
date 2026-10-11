import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { dashboardMonths, aggregateDashboard, aggregateServiceMix } from '../dashboard';
import { brandAccess } from './brand-common';
import { serialize } from './common';
import { listInventory } from './inventory-store';
export async function brandDashboard(brand: string, op: Operator) {
  await brandAccess(brand, op);
  const bounds = dashboardMonths();
  const db = getAdminDb();
  // Updated orders include payments/returns on older orders during this window.
  const [created, updated, lowStock, services] = await Promise.all([
    db.collection('orders').where('brandId', '==', brand).where('createdAt', '>=', bounds.start).where('createdAt', '<', bounds.end).orderBy('createdAt', 'desc').get(),
    db.collection('orders').where('brandId', '==', brand).where('updatedAt', '>=', bounds.start).where('updatedAt', '<', bounds.end).orderBy('updatedAt', 'desc').get(),
    listInventory(brand, op, true),
    brand === 'cveeez' ? taskServiceMix(bounds) : null,
  ]);
  const unique = new Map([...created.docs, ...updated.docs].map(d => [d.id, serialize(d.data())]));
  const orders = [...unique.values()];
  return { current: aggregateDashboard(orders, bounds.current, bounds.end), previous: aggregateDashboard(orders, bounds.start, bounds.current), lowStock, services, bounds: { start: bounds.start.toISOString(), current: bounds.current.toISOString(), end: bounds.end.toISOString() } };
}

const TASK_MIX_CAP = 3000;
/** Tasks carry no brand: they are the cveeez CV business. Only the fields the mix needs are read. */
async function taskServiceMix(bounds: ReturnType<typeof dashboardMonths>) {
  // Newest first: if the cap is ever reached, last month is cut — never this month.
  const snap = await getAdminDb().collection('tasks').where('createdAt', '>=', bounds.start).where('createdAt', '<', bounds.end)
    .orderBy('createdAt', 'desc').select('createdAt', 'status', 'financialPaid', 'services').limit(TASK_MIX_CAP + 1).get();
  const tasks = snap.docs.slice(0, TASK_MIX_CAP).map(d => {
    const t = d.data();
    return { ...t, createdAt: typeof t.createdAt?.toDate === 'function' ? t.createdAt.toDate() : t.createdAt };
  });
  return { current: aggregateServiceMix(tasks, bounds.current, bounds.end), previous: aggregateServiceMix(tasks, bounds.start, bounds.current), incomplete: snap.size > TASK_MIX_CAP };
}
