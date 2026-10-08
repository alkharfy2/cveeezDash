import assert from 'node:assert/strict';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  aggregateModeratorRange, aggregateModeratorRangeSmart, buildDailyRollup,
  compatibleModeratorRollup, isSuccessfulHumanReply, planModeratorRange,
} from '../server/moderator-stats';
import { monthRange } from '../server/moderator-cockpit';

type RecordRow = Record<string, unknown> & { id: string };
const at = (iso: string) => Timestamp.fromDate(new Date(iso));
const scalar = (value: unknown) => value instanceof Timestamp ? value.toMillis() : value as number | string;
class FixtureQuery {
  constructor(readonly db: FixtureDb, readonly name: string, readonly filters: Array<[string, string, unknown]> = []) {}
  where(field: string, op: string, value: unknown) { return new FixtureQuery(this.db, this.name, [...this.filters, [field, op, value]]); }
  doc(id: string) { return { collection: this.name, id }; }
  async get() {
    this.db.reads.push(this.name);
    if (this.db.failCollection === this.name) throw new Error(`source unavailable: ${this.name}`);
    const docs = (this.db.rows[this.name] || []).filter(row => this.filters.every(([field, op, value]) => {
      if (!(field in row)) return false;
      const a = scalar(row[field]), b = scalar(value);
      return op === '==' ? a === b : op === '>=' ? a >= b : op === '<' ? a < b : (() => { throw new Error(op); })();
    })).map(row => ({ id: row.id, data: () => row }));
    return { docs, forEach: (cb: (row: typeof docs[number]) => void) => docs.forEach(cb) };
  }
}
class FixtureDb {
  rows: Record<string, RecordRow[]> = {};
  rollups: Record<string, unknown> = {};
  reads: string[] = [];
  failCollection = '';
  collection(name: string) { return new FixtureQuery(this, name); }
  async getAll(...refs: Array<{ id: string }>) { return refs.map(ref => ({ exists: !!this.rollups[ref.id], data: () => this.rollups[ref.id] })); }
  asFirestore() { return this as unknown as Firestore; }
}
const message = (id: string, conversationId: string, iso: string, fields: Record<string, unknown> = {}): RecordRow => ({
  id, conversationId, timestamp: at(iso), direction: 'outbound', sentBy: 'active', status: 'sent', ...fields,
});
const fixture = () => {
  const db = new FixtureDb();
  db.rows.users = [{ id: 'active', role: 'moderator', name: 'Active', isActive: true }, { id: 'inactive', role: 'moderator', name: 'Inactive', isActive: false }];
  db.rows.tasks = [{ id: 'order', createdAt: at('2026-08-02T12:00:00Z'), moderatorId: 'inactive', financialTotal: 400, financialPaid: 100, status: 'new' }];
  db.rows.whatsapp_conversations = [
    { id: 'no-sale', firstMessageAt: at('2026-08-01T12:00:00Z'), assignedModerator: 'active', status: 'active' },
    { id: 'waiting', firstMessageAt: at('2026-08-01T12:00:00Z'), assignedModerator: 'inactive' },
  ];
  db.rows.whatsapp_messages = [
    message('pre-in', 'no-sale', '2026-08-01T09:00:00Z', { direction: 'inbound', sentBy: '' }),
    message('reply1', 'no-sale', '2026-08-01T09:01:00Z'),
    message('next-in', 'no-sale', '2026-08-02T09:00:00Z', { direction: 'inbound', sentBy: '' }),
    message('reply2', 'no-sale', '2026-08-02T09:02:00Z'),
    message('old-thread', 'started-last-month', '2026-08-02T12:00:00Z', { sentBy: 'inactive' }),
    message('late-covered', 'waiting', '2026-08-02T12:00:01Z'),
    message('bot', 'no-sale', '2026-08-02T12:01:00Z', { automated: true }),
    message('campaign', 'no-sale', '2026-08-02T12:02:00Z', { metadata: { campaignName: 'bulk' } }),
    message('failed', 'no-sale', '2026-08-02T12:03:00Z', { status: 'failed' }),
    message('pending', 'no-sale', '2026-08-02T12:04:00Z', { status: 'pending' }),
    message('unknown', 'no-sale', '2026-08-02T12:05:00Z', { status: undefined }),
  ];
  for (const channel of ['sales_whatsapp', 'gateway', 'messenger']) {
    db.rows[`${channel}_messages`] = [message(`${channel}-reply`, 'no-sale', '2026-08-02T14:00:00Z')];
  }
  return db;
};

async function main() {
  const range = { start: Date.parse('2026-08-01T00:00:00Z'), end: Date.parse('2026-08-04T00:00:00Z') - 1 };
  const db = fixture();
  const result = await aggregateModeratorRange(db.asFirestore(), range.start, range.end);
  const active = result.moderators.find(row => row.uid === 'active')!, inactive = result.moderators.find(row => row.uid === 'inactive')!;
  assert.equal(active.msgsReplied, 6, 'failed, pending, unknown, automation and campaigns must not inflate work');
  assert.equal(active.conversations, 5, 'same official thread twice is one; channel-qualified same IDs are distinct');
  assert.deepEqual([active.msgsOfficial, active.msgsSales, active.msgsGateway, active.msgsMessenger], [3, 1, 1, 1]);
  assert.equal(active.respCount, 2); assert.equal(active.medianResponseSec, 90);
  assert.equal(active.responseUnmeasured, 4, 'no inbound context means unmeasured, never fabricated zero time');
  assert.equal(inactive.msgsReplied, 1); assert.equal(inactive.conversations, 1); assert.equal(inactive.isActive, false);
  assert.equal(inactive.tasks, 1); assert.equal(inactive.revenue, 400); assert.equal(inactive.buyers, 1, 'payment semantics remain unchanged');
  assert.equal(inactive.unansweredConversations, 0, 'another moderator replied to the assigned lead in range');
  console.log('✓ genuine cross-channel evidence, inactive work, repeated/nonbuyer/old threads and financial semantics');

  for (const date of ['2026-08-01', '2026-08-02', '2026-08-03']) db.rollups[date] = await buildDailyRollup(db.asFirestore(), date, Date.parse('2026-08-04T01:00:00Z'));
  const rolled = await aggregateModeratorRangeSmart(db.asFirestore(), range.start, range.end);
  for (const actual of rolled.moderators) {
    const expected = result.moderators.find(row => row.uid === actual.uid)!;
    for (const field of ['msgsReplied', 'conversations', 'tasks', 'revenue', 'buyers', 'respCount', 'responseUnmeasured', 'assignedConversations', 'unansweredConversations'] as const) assert.equal(actual[field], expected[field], field);
  }
  assert.equal(rolled.source, 'rollup');
  console.log('✓ daily rollups union threads and reconcile unanswered when a later day supplies reply');

  const month = monthRange('2026-08'), segments = planModeratorRange(month.start, month.end - 1, Date.parse('2026-10-06T00:00:00Z'));
  assert.equal(segments[0].start, Date.parse('2026-07-31T21:00:00Z'));
  assert.equal(segments[0].useRollup, false); assert.equal(segments.at(-1)!.end, Date.parse('2026-08-31T21:00:00Z') - 1);
  assert.equal(segments.at(-1)!.useRollup, false);
  assert.equal(segments.reduce((total, s) => total + s.end - s.start + 1, 0), month.end - month.start);
  for (let i = 1; i < segments.length; i++) assert.equal(segments[i - 1].end + 1, segments[i].start);
  const todayPlan = planModeratorRange(Date.parse('2026-10-05T00:00:00Z'), Date.parse('2026-10-06T12:00:00Z'), Date.parse('2026-10-06T13:00:00Z'));
  assert.deepEqual(todayPlan.map(s => s.useRollup), [true, false]);
  console.log('✓ Cairo month edges are disjoint exact spans; only fully elapsed UTC days use rollups');

  assert.equal(compatibleModeratorRollup({ ...(db.rollups['2026-08-01'] as object), schemaVersion: undefined }, '2026-08-01'), false);
  const old = db.rollups['2026-08-02'] as { schemaVersion: number }; old.schemaVersion = 1;
  const mixed = await aggregateModeratorRangeSmart(db.asFirestore(), range.start, range.end);
  assert.equal(mixed.moderators.find(row => row.uid === 'active')!.conversations, 5);
  assert.equal(mixed.moderators.find(row => row.uid === 'active')!.msgsReplied, 6);
  console.log('✓ obsolete rollup schema cannot silently lose channels and exact fallback remains correct');

  db.failCollection = 'gateway_messages';
  await assert.rejects(aggregateModeratorRange(db.asFirestore(), range.start, range.end), /source unavailable/);
  console.log('✓ source failure is visible rather than a fabricated zero');
  assert.equal(isSuccessfulHumanReply({ direction: 'outbound', sentBy: 'active', status: 'read', automated: true }), false);
  assert.equal(isSuccessfulHumanReply({ direction: 'outbound', sentBy: 'smart-follow-up', status: 'sent' }), false);
  console.log('✓ automation identity exclusions remain explicit');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
