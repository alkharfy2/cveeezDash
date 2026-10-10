import { NextResponse } from 'next/server';
import type { Operator } from '../../api-auth';
import { can } from '../../access/capabilities';
import type { TodayPayload } from '../today-aggregations';

export function todayScope(viewer: Operator) {
  return can(viewer.access ?? viewer, 'performance.viewTeam') ? 'team' as const : 'personal' as const;
}
export function createTodayHandler(deps: {
  authorize: (req: Request, capability: string) => Promise<Operator | NextResponse>;
  load: (viewer: Operator, now: number) => Promise<TodayPayload>;
  now?: () => number;
}) {
  const cache = new Map<string, { expires: number; promise: Promise<TodayPayload> }>();
  return async (req: Request) => {
    const viewer = await deps.authorize(req, 'kpi.viewOwn');
    if (viewer instanceof NextResponse) return viewer;
    const now = (deps.now ?? Date.now)();
    // Include capabilities: custom grants/revokes must never reuse a broader decision payload.
    const caps = ['finance.verifyPayments', 'attendance.requests', 'pr.approve', 'shifts.manage', 'settings.whatsapp', 'ledger.view', 'orders.manageStatus'];
    const key = [todayScope(viewer), todayScope(viewer) === 'personal' ? viewer.uid : '',
      ...caps.map(cap => Number(can(viewer.access ?? viewer, cap)))].join(':');
    for (const [k, entry] of cache) if (entry.expires <= now) cache.delete(k);
    let entry = cache.get(key);
    if (!entry) {
      entry = { expires: now + 60000, promise: deps.load(viewer, now) };
      const pending = entry;
      pending.promise = pending.promise.then(payload => {
        const statuses = Object.values(payload.sources ?? {});
        if (statuses.length && statuses.every(status => !status.available)) pending.expires = now + 10000;
        return payload;
      });
      cache.set(key, entry);
    }
    try {
      return NextResponse.json(await entry.promise, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
      if (cache.get(key) === entry) cache.delete(key);
      console.error('[today]', error);
      return NextResponse.json({ error: 'تعذر تحميل ملخص اليوم' }, { status: 503 });
    }
  };
}