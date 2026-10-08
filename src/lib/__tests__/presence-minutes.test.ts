import assert from 'node:assert/strict';
import { minuteMarksByDay } from '../attendance/presence-minutes';

let passed = 0;
function test(name: string, run: () => void) { run(); passed++; console.log(`  ✓ ${name}`); }
const ms = (iso: string) => Date.parse(iso);
const asObj = (m: Map<string, number[]>) => Object.fromEntries(m);

// 2026-10-05 بالقاهرة = UTC+3 (صيفي)، فالساعة 10:00 القاهرة = 07:00Z.
test('a 3-minute beat marks every minute it touches', () => {
  assert.deepEqual(asObj(minuteMarksByDay(ms('2026-10-05T07:00:30Z'), ms('2026-10-05T07:03:10Z'))), {
    '2026-10-05': [600, 601, 602, 603],
  });
});

test('a single instant marks its own minute', () => {
  assert.deepEqual(asObj(minuteMarksByDay(ms('2026-10-05T07:00:59Z'), ms('2026-10-05T07:00:59Z'))), { '2026-10-05': [600] });
});

test('a beat across Cairo midnight is split between the two days', () => {
  // 23:58:30 → 00:01:10 بالقاهرة
  assert.deepEqual(asObj(minuteMarksByDay(ms('2026-10-05T20:58:30Z'), ms('2026-10-05T21:01:10Z'))), {
    '2026-10-05': [1438, 1439],
    '2026-10-06': [0, 1],
  });
});

test('after DST ends (UTC+2) minute 0 is still Cairo midnight', () => {
  // 2026-11-02 بالقاهرة بيبدأ 2026-11-01T22:00Z
  assert.deepEqual(asObj(minuteMarksByDay(ms('2026-11-01T22:00:00Z'), ms('2026-11-01T22:01:00Z'))), { '2026-11-02': [0, 1] });
});

test('reversed or invalid ranges mark nothing', () => {
  assert.equal(minuteMarksByDay(ms('2026-10-05T07:03:00Z'), ms('2026-10-05T07:00:00Z')).size, 0);
  assert.equal(minuteMarksByDay(Number.NaN, ms('2026-10-05T07:00:00Z')).size, 0);
});

test('a runaway range is capped to the last 30 minutes', () => {
  const marks = minuteMarksByDay(ms('2026-10-05T05:00:00Z'), ms('2026-10-05T07:00:00Z')).get('2026-10-05') ?? [];
  assert.equal(marks.length, 30);
  assert.equal(marks[marks.length - 1], 600);
});

console.log(`presence-minutes: ${passed} passed`);
