import assert from 'node:assert/strict';
import { Timestamp, type Query } from 'firebase-admin/firestore';
import indexes from '../../../firestore.indexes.json';
import { ownershipHandoffQuery, stalePresenceQuery, awayPresenceQuery } from '../server/cron-read-queries';
import { getLivePresenceStatus, OFFLINE_THRESHOLD_MS, AWAY_THRESHOLD_MS } from '../moderator-presence-utils';
import { isLocked, isReleasable } from '../whatsapp/ownership';

// A query fixture applies filters before returning documents, as Firestore does.
// Counting returned rows catches regressions that move cheap server filters into
// the post-read loop. No credentials or live/emulated database are needed.
type Row = Record<string, unknown> & { id: string };
type Filter = { field: string; op: string; value: unknown };
const scalar = (v: unknown): unknown => v instanceof Timestamp ? v.toMillis() : v;

class FixtureQuery {
  constructor(
    readonly rows: Row[],
    readonly filters: Filter[] = [],
    readonly orders: Array<{ field: string; direction: string }> = [],
  ) {}
  where(field: string, op: string, value: unknown) {
    return new FixtureQuery(this.rows, [...this.filters, { field, op, value }], this.orders);
  }
  orderBy(field: string, direction: string) {
    return new FixtureQuery(this.rows, this.filters, [...this.orders, { field, direction }]);
  }
  get() {
    const docs = this.rows.filter((row) => this.filters.every(({ field, op, value }) => {
      // Firestore's indexed comparisons exclude missing fields.
      if (!(field in row)) return false;
      const a = scalar(row[field]) as number | string;
      const b = scalar(value) as number | string;
      switch (op) {
        case '>': return a > b;
        case '>=': return a >= b;
        case '<': return a < b;
        case '==': return a === b;
        case 'in': return (value as unknown[]).includes(row[field]);
        default: throw new Error(`unsupported operator ${op}`);
      }
    })).sort((a, b) => {
      for (const { field, direction } of this.orders) {
        const av = scalar(a[field]) as number | string;
        const bv = scalar(b[field]) as number | string;
        if (av !== bv) return (av < bv ? -1 : 1) * (direction === 'desc' ? -1 : 1);
      }
      return 0;
    });
    return { docs, returnedDocuments: docs.length };
  }
}

const queryOf = (rows: Row[]) => new FixtureQuery(rows) as unknown as Query;
const fixtureOf = (query: Query) => query as unknown as FixtureQuery;
let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const now = 1_800_000_000_000;
const dayCutoff = now - 24 * 60 * 60_000;
const at = (ms: number) => Timestamp.fromMillis(ms);
const archived: Row[] = Array.from({ length: 1_000 }, (_, i) => ({
  id: `archive_${i}`, unreadCount: 10, lastMessageAt: at(dayCutoff - i - 1),
}));
const buyer = {
  id: 'buyer', unreadCount: 1, lastMessageAt: at(now - 40 * 60_000),
  assignedModerator: 'seller', ownerModerator: 'seller', ownerLocked: true,
  lastMessageDirection: 'inbound', coverageSince: at(now - 35 * 60_000),
};
const recent: Row[] = [
  buyer,
  { id: 'normal', unreadCount: 1, lastMessageAt: at(now - 60_000) },
  { id: 'boundary', unreadCount: 1, lastMessageAt: at(dayCutoff) },
  { id: 'already_read', unreadCount: 0, lastMessageAt: at(now) },
  { id: 'missing_time', unreadCount: 1 },
];

ok('an archived unread backlog is excluded before any document is returned', () => {
  const result = fixtureOf(ownershipHandoffQuery(queryOf([...archived, ...recent]), at(dayCutoff))).get();
  assert.equal(result.returnedDocuments, 3);
  assert.deepEqual(result.docs.map((d) => d.id), ['boundary', 'buyer', 'normal']);
});

ok('recent locked purchasers remain eligible for coverage, never reassignment', () => {
  const result = fixtureOf(ownershipHandoffQuery(queryOf([buyer]), at(dayCutoff))).get();
  assert.equal(result.docs[0].id, 'buyer');
  assert.equal(isLocked(buyer), true);
  assert.equal(isReleasable(buyer, now - 60 * 60_000, now), false);
});

ok('lastMessageAt leads the index so old unread index entries are not scanned', () => {
  const query = fixtureOf(ownershipHandoffQuery(queryOf([]), at(dayCutoff)));
  assert.equal(query.orders[0].field, 'lastMessageAt');
  for (const collectionGroup of ['whatsapp_conversations', 'sales_whatsapp_conversations']) {
    assert.ok(indexes.indexes.some((index) => index.collectionGroup === collectionGroup
      && index.queryScope === 'COLLECTION'
      && index.fields.length === query.orders.length
      && index.fields.every((field, i) => 'order' in field
        && field.fieldPath === query.orders[i].field
        && field.order === 'ASCENDING')),
    `${collectionGroup} needs the same date-leading composite index`);
  }
});

const offlineCutoff = now - OFFLINE_THRESHOLD_MS;
const awayCutoff = now - AWAY_THRESHOLD_MS;
const presence: Row[] = [
  ...Array.from({ length: 1_000 }, (_, i) => ({
    id: `offline_${i}`, status: 'offline', lastHeartbeatAt: at(offlineCutoff - i - 1),
  })),
  { id: 'stale_online', status: 'online', lastHeartbeatAt: at(offlineCutoff - 1) },
  { id: 'stale_away', status: 'away', lastHeartbeatAt: at(offlineCutoff - 1) },
  { id: 'away_boundary', status: 'online', lastHeartbeatAt: at(offlineCutoff) },
  { id: 'fresh', status: 'online', lastHeartbeatAt: at(awayCutoff) },
  { id: 'legacy', lastHeartbeatAt: at(offlineCutoff - 1), tabVisible: true },
  { id: 'no_heartbeat', status: 'online' },
];

ok('already offline staff are excluded even with thousands of dormant records', () => {
  const result = fixtureOf(stalePresenceQuery(queryOf(presence), at(offlineCutoff))).get();
  assert.equal(result.returnedDocuments, 2);
  assert.deepEqual(result.docs.map((d) => d.id), ['stale_online', 'stale_away']);
});

ok('offline and away transitions are disjoint, including the exact cutoff', () => {
  const offline = fixtureOf(stalePresenceQuery(queryOf(presence), at(offlineCutoff))).get();
  const away = fixtureOf(awayPresenceQuery(queryOf(presence), at(offlineCutoff), at(awayCutoff))).get();
  assert.deepEqual(away.docs.map((d) => d.id), ['away_boundary']);
  assert.ok(away.docs.every((doc) => !offline.docs.includes(doc)));
});

ok('legacy status-less docs retain timestamp-derived offline semantics', () => {
  assert.equal(getLivePresenceStatus({ lastHeartbeatAt: at(offlineCutoff - 1), tabVisible: true }, now), 'offline');
  assert.equal(getLivePresenceStatus({}, now), 'offline');
});

ok('the presence transition queries use the existing status/heartbeat index', () => {
  assert.ok(indexes.indexes.some((index) => index.collectionGroup === 'moderator_presence'
    && index.fields.length === 2
    && index.fields[0].fieldPath === 'status'
    && index.fields[1].fieldPath === 'lastHeartbeatAt'));
});

console.log(`\n${passed} cron read regression tests passed`);
