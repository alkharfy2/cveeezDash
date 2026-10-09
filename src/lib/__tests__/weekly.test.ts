import assert from 'node:assert/strict';
import { cycleWeeks, aggregateWeekly } from '../kpi/weekly';
import { aggregateDaily } from '../kpi/aggregate';
import { rankTeam, provisionalComposite } from '../kpi/rank';
import { scorecard, type ScorecardInput } from '../kpi/scorecard';
import type { Daily } from '../kpi/server/processor';
import { businessStartOfDayMsForYmd } from '../tz';

const weeks = cycleWeeks('2026-10');
assert.deepEqual(weeks, [
  { startYmd: '2026-10-01', endYmdExclusive: '2026-10-03' },
  { startYmd: '2026-10-03', endYmdExclusive: '2026-10-10' },
  { startYmd: '2026-10-10', endYmdExclusive: '2026-10-17' },
  { startYmd: '2026-10-17', endYmdExclusive: '2026-10-24' },
  { startYmd: '2026-10-24', endYmdExclusive: '2026-10-31' },
  { startYmd: '2026-10-31', endYmdExclusive: '2026-11-07' },
  { startYmd: '2026-11-07', endYmdExclusive: '2026-11-09' }
]);
// Week boundaries use local dates, including Cairo's DST transition on October 30.
assert.equal((businessStartOfDayMsForYmd('2026-10-31') - businessStartOfDayMsForYmd('2026-10-24')) / 3600000, 169);
assert.throws(() => cycleWeeks('2026-09'), RangeError);
function daily(ymd: string, sec: number, customers: string[]): Daily {
  const buckets = Array(121).fill(0);
  buckets[Math.min(120, Math.floor(sec / 5))] = 1;
  return { uid: 'own', cycleKey: '2026-10', ymd, firstReplies: { count: 1, sumSec: sec, buckets }, customers, activeMinutes: 12, replyDelayMinutes: 3, lateStartMinutes: 4, placeholders: 0, unanswered: 0, aiFirstExcluded: 0, humanMessages: 1 } as Daily;
}
const days = [daily('2026-10-01', 10, ['a', 'b']), daily('2026-10-02', 20, ['b', 'c']), daily('2026-10-03', 600, ['d'])];
const weekly = aggregateWeekly('2026-10', [...days, { ...days[0], uid: 'peer' }, { ...days[0], cycleKey: '2026-11' }, daily('2026-11-09', 5, ['outside'])], 'own');
assert.equal(weekly[0].meanSec, 15);
assert.equal(weekly[0].medianSec, aggregateDaily(days.slice(0, 2), 'own').medianSec);
assert.equal(weekly[0].countedEpisodes, 2);
assert.equal(weekly[0].activeMinutes, 24);
assert.equal(weekly[0].replyDelayMinutes, 6);
assert.equal(weekly[0].lateStartMinutes, 8);
assert.equal(weekly[0].distinctCustomers, 3);
assert.equal(weekly[1].medianSec, 600);
assert.equal(weekly[6].meanSec, null);
const input: ScorecardInput = { workingDays: 26, approvedLeaveDays: 0, absenceDays: 0, pmTargetPerDay: 2, collected: 30000, pmCopies: 52, prAgreements: 5, prContacts: 40, crossSell: 15, firstReplyMeanSec: 80, activeMinutes: 7800, customers: 10, boughtCustomers: 3 };
const rank = rankTeam([{ uid: 'a', input }, { uid: 'b', input }, { uid: 'c', input: { ...input, activeMinutes: 0 } }, { uid: 'd' }]);
assert.deepEqual(rank('a'), { rank: 1, of: 4 });
assert.deepEqual(rank('b'), { rank: 1, of: 4 });
assert.deepEqual(rank('c'), { rank: 3, of: 4 });
assert.deepEqual(rank('d'), { rank: 4, of: 4 });
assert.equal(rank('unknown'), null);
assert.equal(provisionalComposite(scorecard(input)), 100);
assert.ok(Math.abs(provisionalComposite(scorecard({ ...input, collected: 0, firstReplyMeanSec: null, activeMinutes: 3900 }))! - 50 * 10 / 35) < 1e-10);
console.log('✓ Cairo weeks, aggregation, histogram median, customer union, ranking and weights');
