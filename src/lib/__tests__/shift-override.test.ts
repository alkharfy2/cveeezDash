import assert from 'node:assert/strict';
import { resolvedSchedule, createShiftRosterResolver, createShiftOverrideLoader } from '../shift-overrides';
import { getCurrentShiftSlot } from '../shift-slot';
import { shiftWindows } from '../kpi/shift-windows';
import { businessStartOfDayMsForYmd } from '../tz';
import { DEFAULT_SHIFT_CONFIG } from '../shift-types';
import type { WeekSchedule } from '../shift-types';
const schedule: WeekSchedule = { saturday: { morning: true, evening: false, night: false } };
const map = new Map([['2026-10-10__a', 'evening' as const]]);
const resolved = resolvedSchedule(schedule, 'a', '2026-10-10', map);
assert.equal(resolved?.saturday?.morning, false);
assert.equal(resolved?.saturday?.evening, true);
assert.equal(resolvedSchedule(schedule, 'b', '2026-10-10', map), schedule);
assert.equal(schedule.saturday?.morning, true);
assert.equal(resolvedSchedule(schedule, 'a', '2026-10-10', new Map([['2026-10-10__a', null]]))?.saturday?.morning, false);
console.log('shift overrides passed');

async function rosterTest() {
  let reads = 0;
  const resolver = createShiftRosterResolver({ users: async () => [{ uid: 'a', shiftSchedule: schedule }, { uid: 'b', shiftSchedule: schedule }], overrides: async ymd => { reads++; assert.equal(ymd, '2026-10-10'); return map; } });
  assert.deepEqual(await resolver('saturday', 'morning', '2026-10-10'), ['b']);
  assert.deepEqual(await resolver('saturday', 'evening', '2026-10-10'), ['a']);
  assert.equal(reads, 2);
  console.log('DI shift roster passed');
}
rosterTest().catch(e => { console.error(e); process.exitCode = 1; });

async function windowsAndCacheTest() {
  const ymd = '2026-10-10', start = businessStartOfDayMsForYmd(ymd);
  assert.deepEqual(shiftWindows(DEFAULT_SHIFT_CONFIG, schedule, 'a', ymd, map), [{ startMs: start + 17 * 3600000, endMs: start + 24 * 3600000 }]);
  assert.deepEqual(shiftWindows(DEFAULT_SHIFT_CONFIG, schedule, 'b', ymd, map), [{ startMs: start + 9 * 3600000, endMs: start + 17 * 3600000 }]);
  assert.deepEqual(shiftWindows(DEFAULT_SHIFT_CONFIG, schedule, 'a', ymd, new Map([[ymd + '__a', null]])), []);
  assert.equal(getCurrentShiftSlot(DEFAULT_SHIFT_CONFIG, new Date(start + 18 * 3600000)).ymd, ymd);
  const overnight = { ...DEFAULT_SHIFT_CONFIG, night: { startHour: 22, endHour: 8 } };
  const slot = getCurrentShiftSlot(overnight, new Date(start + 2 * 3600000));
  assert.equal(slot.shift, 'night');
  assert.equal(slot.ymd, '2026-10-09');
  assert.equal(slot.day, 'friday');
  assert.deepEqual(shiftWindows(overnight, {}, 'a', ymd, new Map([['2026-10-09__a', 'night']])), [{ startMs: start, endMs: start + 8 * 3600000 }]);
  let time = 0, reads = 0, fail = false;
  const loader = createShiftOverrideLoader(async () => { reads++; if (fail) throw Error('offline'); return map; }, () => time);
  assert.deepEqual(await Promise.all([loader.load(ymd), loader.load(ymd)]), [map, map]);
  assert.equal(reads, 1);
  time = 60_000;
  await loader.load(ymd);
  assert.equal(reads, 2);
  loader.invalidate();
  await loader.load(ymd);
  assert.equal(reads, 3);
  loader.invalidate(); fail = true;
  await assert.rejects(loader.load(ymd));
  fail = false;
  await loader.load(ymd);
  assert.equal(reads, 5);
  console.log('KPI windows, overnight overrides, DI cache and failure retry passed');
}
windowsAndCacheTest().catch(e => { console.error(e); process.exitCode = 1; });
