import assert from 'node:assert/strict';
import { safeAvatarSrc } from '../avatar-src';
import { checkInTiming } from '../attendance/checkin-timing';
import { DEFAULT_ATTENDANCE_SETTINGS } from '../attendance/settings-types';
import { boundedPages } from '../kpi/server/bounded-pages';
import { aggregateDaily } from '../kpi/aggregate';
import type { Daily } from '../kpi/server/processor';
import { recomputeDaily } from '../kpi/server/processor';
import { businessStartOfDayMsForYmd } from '../tz';

async function main() {
  for (const src of ['file:///C:/Users/photo.jpg', 'C:\\Users\\photo.jpg', 'http://external/photo', '//external/photo', '/\\external/photo', 'javascript:alert(1)', ' /photo']) assert.equal(safeAvatarSrc(src), undefined, src);
  for (const src of ['https://example.com/photo', '/photo.jpg', 'data:image/png;base64,abc', 'blob:https://example.com/id']) assert.equal(safeAvatarSrc(src), src);
  const deadline = Date.parse('2026-10-11T08:00:00Z'), min = 60_000, settings = DEFAULT_ATTENDANCE_SETTINGS;
  assert.deepEqual(checkInTiming({ status: 'present_online', checkInAt: { toMillis: () => deadline } }, deadline, deadline + 300 * min, settings), { rejected: false, late: false, lateMinutes: 0 });
  assert.deepEqual(checkInTiming({ status: 'present_offline', checkInAt: deadline + 30 * min }, deadline, deadline + 300 * min, settings), { rejected: false, late: true, lateMinutes: 30 });
  assert.equal(checkInTiming({ status: 'present_online', checkInAt: deadline + 30 * min }, deadline, deadline, settings).lateMinutes, 30, 'Retry cannot turn a late first check-in into on-time');
  assert.equal(checkInTiming(null, deadline, deadline + 300 * min, settings).rejected, true);
  assert.equal(checkInTiming({ status: 'present_online' }, deadline, deadline + 300 * min, settings).rejected, true);
  assert.equal(checkInTiming({ status: 'absent', checkInAt: deadline }, deadline, deadline + 30 * min, settings).lateMinutes, 30, 'Absent correction retains current-time classification');
  assert.equal(checkInTiming({ status: 'absent', checkInAt: deadline }, deadline, deadline + 300 * min, settings).rejected, true);
  assert.equal(checkInTiming({ status: 'late_extended', lateExtendedUntilMs: deadline + 40 * min }, deadline, deadline + 30 * min, settings).late, false);

  const calls: number[] = [];
  function query(n: number, after = -1, cap = 0): any {
    return { startAfter: (doc: { i: number }) => query(n, doc.i), limit: (size: number) => query(n, after, size), get: async () => {
      calls.push(cap); assert.ok(cap > 0 && cap <= 500);
      return { docs: Array.from({ length: Math.min(cap, n - after - 1) }, (_, i) => ({ id: String(after + i + 1), i: after + i + 1 })) };
    } };
  }
  for (const n of [0, 500, 2001, 3000, 20000, 50000]) {
    const result = await boundedPages(query(n), Math.max(3000, n), 'تجاوز الحد');
    assert.equal(result.size, n); assert.equal(new Set(result.docs.map(d => d.id)).size, n);
  }
  await assert.rejects(boundedPages(query(3001), 3000, 'تجاوز الحد'), /تجاوز الحد/);
  assert.equal(calls.at(-1), 1, 'Read only one overflow sentinel at the ceiling');
  const day = { firstReplies: { count: 0, sumSec: 0, buckets: [] }, customers: ['whatsapp__one'], customersIncomplete: true } as unknown as Daily;
  assert.equal(aggregateDaily([day], 'employee').customersCapped, true, 'Explicit incompleteness survives aggregation');
  assert.equal(aggregateDaily([{ ...day, customersIncomplete: false }], 'employee').customersCapped, false);
  const ymd = '2026-10-11', uid = 'A'.repeat(28), stamp = businessStartOfDayMsForYmd(ymd) + 60_000;
  let customerCount = 2001;
  const fakeDb = { collection(name: string) {
    const query = { name, where: () => query, orderBy: () => query, doc: () => ({ get: async () => ({ exists: false, data: () => undefined }) }) };
    return query;
  } };
  const context = { db: fakeDb, dayEvents: new Map([[ymd, new Map()]]), check: () => {}, loadOverrides: async () => {}, windows: () => [], shift: () => null,
    pages: async (q: { name: string }) => q.name === 'whatsapp_messages' ? Array.from({ length: customerCount }, (_, i) => ({ id: String(i), data: () => ({ sentBy: uid, direction: 'outbound', timestamp: stamp, createdAt: stamp, conversationId: 'customer' + i, content: { text: 'رد بشري' } }) })) : [],
  } as unknown as Parameters<typeof recomputeDaily>[0];
  const truncated = await recomputeDaily(context, ymd, uid, false);
  assert.equal(truncated.customers.length, 2000);
  assert.equal(truncated.customersIncomplete, true, 'Processor records actual customer overflow explicitly');
  customerCount = 2000;
  assert.equal((await recomputeDaily(context, ymd, uid, false)).customersIncomplete, false, 'Exact ceiling remains complete');
  console.log('Oct 11 avatar, first check-in timing, bounded pagination and explicit customer incompleteness passed');
}
void main().catch(e => { console.error(e); process.exitCode = 1; });
