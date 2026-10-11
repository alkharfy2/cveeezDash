import assert from 'node:assert/strict';
import { periodWindows, teamPerformance, privatePerformance } from '../kpi/performance';
import { scorecard, type ScorecardInput } from '../kpi/scorecard';
import type { Daily } from '../kpi/server/processor';
import { businessStartOfDayMsForYmd as day } from '../tz';

const input: ScorecardInput = { workingDays: 33, approvedLeaveDays: 0, absenceDays: 0, pmTargetPerDay: 2, collected: 0, pmCopies: 0, prAgreements: 0, prContacts: 0, crossSell: 0, firstReplyMeanSec: null, activeMinutes: 0, customers: 0, boughtCustomers: 0 };
function daily(ymd: string, activeMinutes: number, customers: string[], sec = 60): Daily {
  const buckets = Array(121).fill(0);
  buckets[Math.min(120, Math.floor(sec / 5))] = 1;
  return { uid: 'mod', cycleKey: '2026-10', ymd, firstReplies: { count: 1, sumSec: sec, buckets }, customers, activeMinutes, replyDelayMinutes: 2, lateStartMinutes: 5, placeholders: 0, unanswered: 0, aiFirstExcluded: 0, humanMessages: 3 } as Daily;
}
// «Now» = Sunday 18 Oct 2026, 15:00 Cairo — today (18th) is still running, so it is never counted.
const now = day('2026-10-18') + 15 * 3600e3;
const w = periodWindows('2026-10', now);
assert.deepEqual(w.last7, { fromYmd: '2026-10-11', toYmdExclusive: '2026-10-18' });
assert.deepEqual(w.prev7, { fromYmd: '2026-10-04', toYmdExclusive: '2026-10-11' });
assert.deepEqual(w.yesterday, { fromYmd: '2026-10-17', toYmdExclusive: '2026-10-18' });
assert.deepEqual(w.lastWeekDay, { fromYmd: '2026-10-10', toYmdExclusive: '2026-10-11' });

const days = [
  daily('2026-10-05', 100, ['a']), daily('2026-10-10', 200, ['b', 'c']), // previous week (10th = same weekday as 17th)
  daily('2026-10-12', 300, ['c']), daily('2026-10-17', 400, ['d', 'e', 'f'], 30), // last 7 days
  daily('2026-10-18', 999, ['today']), // today — excluded
];
const sales = [
  { date: day('2026-10-10') + 3600e3, amount: 250, counted: true },
  { date: day('2026-10-17') + 3600e3, amount: 500, counted: true },
  { date: day('2026-10-17') + 7200e3, amount: 100, counted: false }, // flagged and not confirmed → never counted
  { date: day('2026-10-18') + 3600e3, amount: 900, counted: true }, // today → excluded
];
const [m] = teamPerformance('2026-10', [{ uid: 'mod', name: 'Mod', days, card: scorecard(input), sales }], now);
assert.equal(m.periods.last7.activeMinutes, 700);
assert.equal(m.periods.prev7.activeMinutes, 300);
assert.equal(m.periods.last7.distinctCustomers, 4);
assert.equal(m.periods.last7.collected, 500);
assert.equal(m.periods.prev7.collected, 250);
assert.equal(m.periods.yesterday.collected, 500);
assert.equal(m.periods.lastWeekDay.collected, 250);
assert.equal(m.periods.yesterday.distinctCustomers, 3);
assert.equal(m.periods.lastWeekDay.activeMinutes, 200);
assert.ok(m.periods.yesterday.medianSec! < m.periods.lastWeekDay.medianSec!);
assert.equal(m.periods.prev7.complete, true);

// Without statement sales (old frozen snapshots) money is unknown, not zero.
const [noSales] = teamPerformance('2026-10', [{ uid: 'mod', name: 'Mod', days, card: scorecard(input) }], now);
assert.equal(noSales.periods.last7.collected, null);

// Early in a cycle the older window reaches before the cycle start — flagged so the screen doesn't show a fake drop.
const early = teamPerformance('2026-10', [{ uid: 'mod', name: 'Mod', days, card: scorecard(input), sales }], day('2026-10-05') + 3600e3)[0];
assert.equal(early.periods.prev7.complete, false);

// A closed cycle compares its own last days, not today's.
assert.deepEqual(periodWindows('2026-10', day('2026-12-01')).yesterday, { fromYmd: '2026-11-08', toYmdExclusive: '2026-11-09' });

// The moderator's own projection keeps its explicit shape (no period money added there).
assert.equal('periods' in privatePerformance('2026-10', 'mod', [m]), false);
console.log('✓ period comparison: completed days only, confirmed sales only, same weekday, cycle-start and closed-cycle windows');
