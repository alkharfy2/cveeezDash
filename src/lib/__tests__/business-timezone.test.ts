import assert from 'node:assert/strict';
import { businessStartOfDayMs, businessStartOfDayMsForYmd, businessYmd, formatBusinessTime } from '../tz';

let passed = 0;
function test(name: string, run: () => void) { run(); passed++; console.log(`  ✓ ${name}`); }
const ms = (iso: string) => Date.parse(iso);

test('all instants in a date share an exact boundary despite fractional milliseconds', () => {
  const expected = ms('2026-10-04T21:00:00.000Z');
  for (const instant of ['2026-10-04T21:00:00.001Z', '2026-10-05T10:00:00.123Z', '2026-10-05T10:00:00.456Z', '2026-10-05T20:59:59.999Z']) {
    assert.equal(businessStartOfDayMs(ms(instant)), expected);
    assert.equal(businessStartOfDayMs(ms(instant)) % 1000, 0);
  }
});

test('normal winter UTC+2 and summer UTC+3 midnights match Cairo calendar dates', () => {
  assert.equal(businessStartOfDayMs(ms('2026-01-10T08:00:00.731Z')), ms('2026-01-09T22:00:00Z'));
  assert.equal(businessStartOfDayMs(ms('2026-07-10T08:00:00.911Z')), ms('2026-07-09T21:00:00Z'));
  assert.equal(formatBusinessTime(businessStartOfDayMsForYmd('2026-01-10')), '00:00');
  assert.equal(formatBusinessTime(businessStartOfDayMsForYmd('2026-07-10')), '00:00');
});

test('spring DST day begins at the actual 01:00 boundary instead of the previous date', () => {
  const boundary = ms('2026-04-23T22:00:00Z');
  assert.equal(businessStartOfDayMsForYmd('2026-04-24'), boundary);
  assert.equal(businessStartOfDayMs(ms('2026-04-24T08:00:00.333Z')), boundary);
  assert.equal(businessStartOfDayMs(boundary), boundary);
  assert.equal(businessYmd(boundary - 1), '2026-04-23');
  assert.equal(businessYmd(boundary), '2026-04-24');
  assert.equal(formatBusinessTime(boundary), '01:00');
});

test('fall rollback keeps both repeated 23:00 hours on October29 and October30 starts once', () => {
  const previousBoundary = ms('2026-10-28T21:00:00Z');
  const boundary = ms('2026-10-29T22:00:00Z');
  assert.equal(businessStartOfDayMsForYmd('2026-10-29'), previousBoundary);
  for (const instant of ['2026-10-29T20:30:00.555Z', '2026-10-29T21:30:00.555Z']) {
    assert.equal(formatBusinessTime(ms(instant)), '23:30');
    assert.equal(businessStartOfDayMs(ms(instant)), previousBoundary);
  }
  assert.equal(businessStartOfDayMsForYmd('2026-10-30'), boundary);
  assert.equal(businessStartOfDayMs(ms('2026-10-30T08:00:00.555Z')), boundary);
  assert.equal(businessYmd(boundary - 1), '2026-10-29');
  assert.equal(businessYmd(boundary), '2026-10-30');
});

test('consecutive calendar date boundaries span23,24 or25 hours across DST', () => {
  const hours = (from: string, to: string) => (businessStartOfDayMsForYmd(to) - businessStartOfDayMsForYmd(from)) / 3_600_000;
  assert.equal(hours('2026-04-23', '2026-04-24'), 24);
  assert.equal(hours('2026-04-24', '2026-04-25'), 23);
  assert.equal(hours('2026-10-28', '2026-10-29'), 24);
  assert.equal(hours('2026-10-29', '2026-10-30'), 25);
  assert.equal(hours('2026-10-30', '2026-10-31'), 24);
});

test('ForYmd and instant APIs agree before/after transitions and remain stable through cache eviction', () => {
  const dates = ['2026-04-23', '2026-04-24', '2026-04-25', '2026-10-29', '2026-10-30', '2026-10-31'];
  const expected = dates.map((date) => businessStartOfDayMsForYmd(date));
  for (let i = 0; i < 140; i++) {
    const date = new Date(ms('2026-01-01T12:00:00Z') + i * 86_400_000).toISOString().slice(0, 10);
    businessStartOfDayMsForYmd(date);
  }
  dates.forEach((date, i) => {
    const boundary = businessStartOfDayMsForYmd(date);
    assert.equal(boundary, expected[i]);
    assert.equal(businessStartOfDayMs(ms(`${date}T12:34:56.789Z`)), boundary);
    assert.equal(businessStartOfDayMs(boundary + 1), boundary);
    assert.equal(businessYmd(boundary), date);
  });
});

console.log(`\n${passed} Cairo calendar boundary checks passed.`);
