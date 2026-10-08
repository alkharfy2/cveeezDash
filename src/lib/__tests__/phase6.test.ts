import assert from 'node:assert/strict';
import { extractCoordinates, verifyHomeLocation } from '../attendance/location-ref';
import { computeStartLateness } from '../kpi/lateness';
import { computeQuietAvailableIntervals } from '../kpi/quiet-time';
import { activeTime } from '../kpi/active-time';
import { computeMonthDeductions } from '../attendance/deductions';
import { mergeAttendanceSettings } from '../attendance/settings-types';

for (const url of [
  'https://www.google.com/maps/@30.0444,31.2357,15z',
  'https://maps.google.com/?q=30.0444,31.2357',
  'https://www.google.com/maps/place/.../data=!3m1!4b1!4m6!3m5!1s0x0:0x0!7e2!8m2!3d30.0444!4d31.2357',
]) assert.deepEqual(extractCoordinates(url), { lat: 30.0444, lng: 31.2357 });
assert.equal(extractCoordinates('https://g.co/kgs/abc'), null);
assert.equal(extractCoordinates('?q=91,181'), null);
assert.equal(extractCoordinates('%invalid'), null);
assert.deepEqual(extractCoordinates('?q=-30.5%2C-31.2'), { lat: -30.5, lng: -31.2 });
assert.equal(computeStartLateness(5 * 60000, 0), 0);
assert.equal(computeStartLateness(12 * 60000, 0), 12);
assert.equal(computeStartLateness(-10 * 60000, 0), 0);
assert.equal(computeStartLateness(10 * 60000, 0), 0);
assert.equal(computeStartLateness(NaN, 0), 0);
const windows = [{ startMs: 0, endMs: 600000 }];
assert.deepEqual(computeQuietAvailableIntervals([0, 1, 2, 3], [[60000, 120000]], windows, 0), [[0, 60000], [120000, 240000]]);
assert.deepEqual(computeQuietAvailableIntervals([0, 0, 1, -1, NaN], [[30000, 90000], [60000, 100000]], windows, 0), [[0, 30000], [100000, 120000]]);
assert.deepEqual(computeQuietAvailableIntervals([0, 1], [], [{ startMs: 30000, endMs: 90000 }], 0), [[30000, 90000]]);
assert.deepEqual(computeQuietAvailableIntervals([0], [[0, 600000]], windows, 0), []);
assert.deepEqual(computeQuietAvailableIntervals([], [], windows, 0), []);
assert.deepEqual(computeQuietAvailableIntervals([0], [], [{ startMs: 1000, endMs: 61000 }], 1000), [[1000, 61000]]);
const messages = [{ id: 'm', direction: 'outbound' as const, actor: 'human' as const, uid: 'u', atMs: 0, textLength: 10, contentType: 'text' }];
const replies = activeTime('u', messages, windows).totalMinutes;
const combined = activeTime('u', messages, windows, [[0, 60000]]).totalMinutes;
assert.equal(replies, 10);
assert.equal(combined - replies, 0);
const deductions = computeMonthDeductions({ days: [
  { ymd: '2026-10-11' },
  { ymd: '2026-10-12', status: 'pending' },
  { ymd: '2026-10-13', status: 'emergency' },
  { ymd: '2026-10-14', status: 'leave_planned' },
  { ymd: '2026-10-15', off: true },
], settings: mergeAttendanceSettings(null) });
assert.equal(deductions.totals.absentCount, 3);
console.log('Phase 6 pure logic passed');

const homes = [{ id: 'home', label: 'home', lat: 30, lng: 31 }];
assert.equal(verifyHomeLocation({ lat: 30, lng: 31, accuracy: 200 }, homes).verified, true);
assert.equal(verifyHomeLocation({ lat: 30, lng: 31, accuracy: 201 }, homes).reason, 'poor-accuracy');
assert.equal(verifyHomeLocation({ lat: 30, lng: 31 }, homes).verified, false);
assert.equal(verifyHomeLocation(null, homes).reason, 'no-fix');
assert.equal(verifyHomeLocation({ lat: 30, lng: 31, accuracy: 1 }, []).reason, 'no-locations-configured');
assert.equal(verifyHomeLocation({ lat: 30.003, lng: 31, accuracy: 200 }, homes).reason, 'out-of-range');
assert.equal(verifyHomeLocation({ lat: NaN, lng: 31, accuracy: 1 }, homes).reason, 'no-fix');

assert.equal(computeMonthDeductions({ days: [{ ymd: '2026-10-11', status: 'leave' as any }], settings: mergeAttendanceSettings(null) }).totals.absentCount, 1);

// Historical non-present states retain the old zero result, including missing detection.
for (const status of [undefined, 'leave', 'emergency', 'pending', 'late_extended', 'leave_planned']) {
  const old = computeMonthDeductions({ days: [{ ymd: '2026-10-05', status: status as any }], settings: mergeAttendanceSettings(null) });
  assert.equal(old.totals.totalDays, 0);
  assert.equal(old.days[0].status, status ?? 'pending');
}
for (const ymd of ['2026-10-09', '2026-10-10']) {
  for (const status of [undefined, 'leave', 'emergency', 'pending', 'late_extended']) {
    assert.equal(computeMonthDeductions({ days: [{ ymd, status: status as any }], settings: mergeAttendanceSettings(null) }).totals.absentCount, 1);
  }
}
const unverifiedDay = { ymd: '2026-10-10', status: 'present_online' as const, locationVerdict: 'unverified', locationVerified: null };
assert.equal(computeMonthDeductions({ days: [unverifiedDay], settings: mergeAttendanceSettings(null) }).totals.totalDays, 0);
assert.deepEqual(computeQuietAvailableIntervals([0, 1, 2], [[90000, 30000], [30000, 30000]], [{ startMs: 0, endMs: 60000 }, { startMs: 120000, endMs: 180000 }, { startMs: 180000, endMs: 120000 }], 0), [[0, 60000], [120000, 180000]]);
