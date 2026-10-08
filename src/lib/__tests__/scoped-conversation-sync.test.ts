import assert from 'node:assert/strict';
import { Timestamp, type CollectionReference } from 'firebase-admin/firestore';
import {
  encodeMessageCursor, mergeScopedMessages, parseMessageCursor, SCOPED_RECONCILE_MS,
  type ScopedMessage,
} from '../scoped-conversation-sync';
import { createMessageQueryCache, readScopedMessageBatch } from '../server/task-message-query';

type Stored = { id: string; conversationId: string; timestamp: Timestamp; updatedAt?: Timestamp; status: string; content?: { text?: string; mediaUrl?: string } };
const now = 1_800_000_000_000;
let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn(); passed++; console.log(`  ✓ ${name}`);
}

// In-memory query model: verifies which documents are actually returned/read,
// including missing updatedAt fields on legacy history and exact timestamp ties.
function fakeCollection(rows: Stored[], readMs = now) {
  const reads: Array<{ field: string; returned: number }> = [];
  let missingIndex = false;
  const compare = (a: Timestamp, b: Timestamp) => a.seconds - b.seconds || a.nanoseconds - b.nanoseconds;
  const query = (filters: Array<[string, string, unknown]> = [], order = 'timestamp', cap = 100): any => ({
    where: (field: string, op: string, value: unknown) => query([...filters, [field, op, value]], order, cap),
    orderBy: (field: string) => query(filters, field, cap),
    limit: (limit: number) => query(filters, order, limit),
    get: async () => {
      if (order === 'updatedAt' && missingIndex) throw Object.assign(new Error('index missing'), { code: 9 });
      const found = rows.filter((row) => filters.every(([field, op, value]) => {
        const actual = row[field as keyof Stored];
        return op === '==' ? actual === value : actual instanceof Timestamp && compare(actual, value as Timestamp) >= 0;
      })).filter((row) => row[order as keyof Stored] instanceof Timestamp)
        .sort((a, b) => compare(b[order as 'timestamp'], a[order as 'timestamp']) || (a.id < b.id ? 1 : -1)).slice(0, cap);
      reads.push({ field: order, returned: found.length });
      return {
        size: found.length,
        readTime: Timestamp.fromMillis(readMs),
        docs: found.map((row) => ({ id: row.id, data: () => row })),
      };
    },
  });
  return {
    collection: query() as CollectionReference, reads,
    setMissingIndex: (value: boolean) => { missingIndex = value; },
  };
}

const row = (id: string, timestamp: Timestamp, updatedAt?: Timestamp, status = 'sent'): Stored => ({
  id, conversationId: 'conv', timestamp, updatedAt, status, content: { text: id },
});

async function main() {
  await test('initial window retains legacy messages and newest 100 in ascending display order', async () => {
    const rows = Array.from({ length: 130 }, (_, i) => row(`m${String(i).padStart(3, '0')}`, Timestamp.fromMillis(now - 130_000 + i * 1000)));
    rows.push({ ...row('other', Timestamp.fromMillis(now)), conversationId: 'other-conv' });
    const db = fakeCollection(rows);
    const batch = await readScopedMessageBatch(db.collection, 'conv', null, now);
    assert.equal(batch.reset, true);
    assert.equal(batch.messages.length, 100);
    assert.equal(batch.messages[0].id, 'm030');
    assert.equal(batch.messages.at(-1)?.id, 'm129');
    assert.deepEqual(db.reads, [{ field: 'timestamp', returned: 100 }]);
    assert.equal(parseMessageCursor(batch.cursor)?.seconds, Timestamp.fromMillis(now).seconds);
  });

  await test('unchanged poll reads no history; read boundary advances even with no new messages', async () => {
    const db = fakeCollection([row('old', Timestamp.fromMillis(now - 50_000), Timestamp.fromMillis(now - 50_000))], now + 15_000);
    const cursor = { seconds: Timestamp.fromMillis(now).seconds, nanoseconds: 0, resetAt: now };
    const batch = await readScopedMessageBatch(db.collection, 'conv', cursor, now + 15_000);
    assert.equal(batch.reset, false);
    assert.deepEqual(batch.messages, []);
    assert.deepEqual(db.reads, [{ field: 'updatedAt', returned: 0 }]);
    assert.equal(parseMessageCursor(batch.cursor)?.seconds, Timestamp.fromMillis(now + 15_000).seconds);
  });

  await test('receipt and late media changes to legacy bubbles arrive in the next delta', async () => {
    const receipt = row('receipt', Timestamp.fromMillis(now - 50_000), Timestamp.fromMillis(now + 1000), 'read');
    const media = row('media', Timestamp.fromMillis(now - 40_000), Timestamp.fromMillis(now + 2000));
    media.content = { mediaUrl: 'https://example.test/permanent.png' };
    const db = fakeCollection([receipt, media], now + 15_000);
    const batch = await readScopedMessageBatch(db.collection, 'conv', { seconds: now / 1000, nanoseconds: 0, resetAt: now }, now + 15_000);
    const original: ScopedMessage[] = [
      { id: 'receipt', direction: 'outbound', type: 'text', text: 'hello', timestamp: now - 50_000, status: 'sent' },
      { id: 'media', direction: 'inbound', type: 'image', text: '', timestamp: now - 40_000 },
    ];
    const merged = mergeScopedMessages(original, batch.messages, batch.reset);
    assert.equal(merged.find((m) => m.id === 'receipt')?.status, 'read');
    assert.equal(merged.find((m) => m.id === 'media')?.mediaUrl, 'https://example.test/permanent.png');
    assert.equal(merged.length, 2);
  });

  await test('exact boundary ties are included; timestamp nanoseconds and id order are preserved', async () => {
    const at = new Timestamp(now / 1000, 123456789);
    const db = fakeCollection([
      row('b', new Timestamp(now / 1000 - 10, 2), at),
      row('a', new Timestamp(now / 1000 - 10, 2), at),
      row('c', new Timestamp(now / 1000 - 10, 1), at),
    ]);
    const batch = await readScopedMessageBatch(db.collection, 'conv', { seconds: at.seconds, nanoseconds: at.nanoseconds, resetAt: now }, now);
    assert.deepEqual(batch.messages.map((m) => m.id), ['c', 'a', 'b']);
    const merged = mergeScopedMessages(batch.messages, batch.messages, false);
    assert.equal(merged.length, 3);
  });

  await test('more than 100 changed messages reset to exact newest window instead of dropping changes', async () => {
    const rows = Array.from({ length: 120 }, (_, i) => row(`m${i}`, Timestamp.fromMillis(now - i * 1000), Timestamp.fromMillis(now + i)));
    const db = fakeCollection(rows, now + 15_000);
    const batch = await readScopedMessageBatch(db.collection, 'conv', { seconds: now / 1000, nanoseconds: 0, resetAt: now }, now + 15_000);
    assert.equal(batch.reset, true);
    assert.equal(batch.messages.length, 100);
    assert.ok(batch.messages.some((m) => m.id === 'm0'));
    assert.ok(!batch.messages.some((m) => m.id === 'm119'));
    assert.deepEqual(db.reads.map((r) => r.returned), [101, 100]);
  });

  await test('periodic reconcile removes deleted bubbles and catches unstamped historical backfill', async () => {
    const db = fakeCollection([row('backfilled', Timestamp.fromMillis(now - 100_000))], now + SCOPED_RECONCILE_MS);
    const batch = await readScopedMessageBatch(db.collection, 'conv', { seconds: now / 1000, nanoseconds: 0, resetAt: now }, now + SCOPED_RECONCILE_MS);
    const result = mergeScopedMessages([{ id: 'deleted', direction: 'inbound', type: 'text', text: '', timestamp: 1 }], batch.messages, batch.reset);
    assert.deepEqual(result.map((m) => m.id), ['backfilled']);
    assert.deepEqual(db.reads.map((r) => r.field), ['timestamp']);
  });

  await test('missing deployed index falls back to a complete window; other failures propagate', async () => {
    const db = fakeCollection([row('old', Timestamp.fromMillis(now - 5000))]);
    db.setMissingIndex(true);
    const batch = await readScopedMessageBatch(db.collection, 'conv', { seconds: now / 1000, nanoseconds: 0, resetAt: now }, now);
    assert.equal(batch.reset, true);
    assert.equal(batch.messages[0].id, 'old');
    const unavailable = { where: () => ({ where: () => ({ orderBy: () => ({ limit: () => ({ get: async () => { throw Object.assign(new Error('quota'), { code: 8 }); } }) }) }) }) } as unknown as CollectionReference;
    await assert.rejects(readScopedMessageBatch(unavailable, 'conv', { seconds: now / 1000, nanoseconds: 0, resetAt: now }, now), /quota/);
  });

  await test('query cache coalesces concurrency, retries failures, bounds entries and bypasses after sends', async () => {
    const cached = createMessageQueryCache(3000, 2);
    let calls = 0;
    const batch = { messages: [], cursor: 'cursor', reset: false };
    const loader = async () => { calls++; await Promise.resolve(); return batch; };
    const [a, b] = await Promise.all([cached('conv', loader), cached('conv', loader)]);
    assert.equal(a, b);
    assert.equal(calls, 1);
    await cached('conv', loader, true);
    assert.equal(calls, 2);
    await cached('second', loader); await cached('third', loader); await cached('conv', loader);
    assert.equal(calls, 5);
    await assert.rejects(cached('bad', async () => { throw new Error('retry'); }), /retry/);
    assert.equal(await cached('bad', loader), batch);
  });

  await test('cursor validation rejects malformed or unsafe numeric values and round-trips nanoseconds', () => {
    for (const invalid of [null, '', '1:0', '-1:0:5', '1:1000000000:5', '9007199254740992:0:5', '1:0:NaN']) assert.equal(parseMessageCursor(invalid), null);
    const valid = { seconds: now / 1000, nanoseconds: 999999999, resetAt: now };
    assert.deepEqual(parseMessageCursor(encodeMessageCursor(valid)), valid);
  });
  console.log(`\n${passed} scoped conversation synchronization checks passed.`);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
