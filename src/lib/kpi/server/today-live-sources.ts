// Process-wide live copies of the cycle-wide data behind the Today screen.
//
// Why: every open home tab refreshes Today once a minute, and each refresh downloaded the whole
// cycle's tasks, orders and sale reviews again — team-wide even for a moderator's personal view —
// plus the statements and the team's last 7 kpi_daily days. These listeners read each set once,
// then only the documents that change, and every viewer on the process shares them.
//
// Values are the Admin SDK's DocumentData objects, shared by every request: consumers must treat
// `data()` as read-only (saleLines/aggregateToday build new objects and never mutate rows).
import { FieldPath, type DocumentData, type Firestore, type Query } from 'firebase-admin/firestore';
import { SharedQueryCache } from '../../server/shared-query-cache';
import { moneyMillis, type SaleReview } from '../statement-money';
import { cycleBounds } from '../cycle';

export type LiveRows = { docs: { id: string; data(): DocumentData }[]; size: number };

export interface TodayLiveSources {
  /** Tasks created in the cycle, newest first (same order as the paged query it replaces). */
  tasks(cycle: string): Promise<LiveRows>;
  /** Orders updated since the cycle started, oldest update first. */
  orders(cycle: string): Promise<LiveRows>;
  saleReviews(cycle: string): Promise<SaleReview[]>;
  /** Up to `statementCap + 1` rows: the caller decides what an overflow means. */
  statements(cycle: string): Promise<LiveRows>;
  /** Team-wide kpi_daily rows for [fromYmd, toYmd], up to `dailyCap + 1` rows. */
  teamDaily(fromYmd: string, toYmd: string): Promise<LiveRows>;
}

// Kept warm through the day: a home tab in the background stops polling, so with the default
// 10 idle minutes every return to it re-downloaded the cycle; staying subscribed costs one read
// per changed document (same reasoning as the task list store).
const IDLE_MS = 12 * 60 * 60_000;

function live(query: () => Query) {
  return new SharedQueryCache<DocumentData>({
    idleMs: IDLE_MS,
    subscribe: (receive, fail) => query().onSnapshot(snapshot => receive(snapshot.docChanges().map(change => ({
      type: change.type, id: change.doc.id,
      value: change.type === 'removed' ? undefined : change.doc.data(),
    }))), fail),
  });
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function rows(values: ReadonlyMap<string, DocumentData>, key: (data: DocumentData) => number | string, direction: 1 | -1): LiveRows {
  const docs = [...values].map(([id, data]) => ({ id, data: () => data }));
  docs.sort((a, b) => {
    const x = key(a.data()), y = key(b.data());
    const byKey = typeof x === 'string' && typeof y === 'string' ? byId(x, y) : (Number(x) - Number(y)) || 0;
    return direction * (byKey || byId(a.id, b.id));
  });
  return { docs, size: docs.length };
}

/** The listeners hold `cap + 1` documents, so more than `cap` means the real set overflowed. */
function capped(values: ReadonlyMap<string, DocumentData>, cap: number, message: string) {
  if (values.size > cap) throw new RangeError(message);
  return values;
}

export function createTodayLiveSources(db: Firestore, caps: { money: number; statements: number; daily: number }): TodayLiveSources {
  const caches = new Map<string, SharedQueryCache<DocumentData>>();
  const cache = (key: string, query: () => Query) => {
    let found = caches.get(key);
    if (!found) caches.set(key, found = live(query));
    return found;
  };
  return {
    async tasks(cycle) {
      const b = cycleBounds(cycle);
      const values = await cache('tasks:' + cycle, () => db.collection('tasks')
        .where('createdAt', '>=', new Date(b.startMs)).where('createdAt', '<', new Date(b.endMs))
        .orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc').limit(caps.money + 1)).read();
      return rows(capped(values, caps.money, 'المبيعات تجاوزت حد القراءة'), d => moneyMillis(d.createdAt), -1);
    },
    async orders(cycle) {
      const b = cycleBounds(cycle);
      const values = await cache('orders:' + cycle, () => db.collection('orders')
        .where('updatedAt', '>=', new Date(b.startMs))
        .orderBy('updatedAt').orderBy(FieldPath.documentId()).limit(caps.money + 1)).read();
      return rows(capped(values, caps.money, 'الطلبات تجاوزت حد القراءة'), d => moneyMillis(d.updatedAt), 1);
    },
    async saleReviews(cycle) {
      const values = await cache('reviews:' + cycle, () => db.collection('kpi_sale_reviews')
        .where('cycleKey', '==', cycle).limit(caps.money + 1)).read();
      return [...capped(values, caps.money, 'مراجعات المبيعات تجاوزت حد القراءة').values()] as SaleReview[];
    },
    async statements(cycle) {
      const values = await cache('statements:' + cycle, () => db.collection('payroll_statements')
        .where('cycleKey', '==', cycle).limit(caps.statements + 1)).read();
      return rows(values, () => 0, 1);
    },
    async teamDaily(fromYmd, toYmd) {
      const values = await cache('daily:' + fromYmd + ':' + toYmd, () => db.collection('kpi_daily')
        .where('ymd', '>=', fromYmd).where('ymd', '<=', toYmd).limit(caps.daily + 1)).read();
      return rows(values, d => String(d.ymd ?? ''), 1);
    },
  };
}
