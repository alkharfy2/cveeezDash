/**
 * Unit tests for the moderator-rollup data-quality gate.
 *
 * Run: npx tsx src/lib/__tests__/moderator-stats-quality.test.ts
 * (Project has no test runner configured; these are assertion-based scripts.)
 *
 * Context: `buyers` used to require `status === 'done'`, but the nightly rollup
 * runs ~02:30 the morning AFTER the day it aggregates, when a task created that
 * day has not reached 'done' yet — so every nightly doc stored buyers: 0 while
 * the one-off backfill of Apr-16→Jun-13 (run once on 2026-06-15, over statuses
 * that had matured) stored real numbers. That mix is what looked like a business
 * collapse (143 → 74 → 2). These tests pin the anomaly detector that would have
 * surfaced it on day one.
 */

import { checkRollupQuality, type AggQuality } from '../server/moderator-stats';

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${testName}`);
  } else {
    failed++;
    console.log(`  ❌ ${testName}`);
  }
}

const q = (over: Partial<AggQuality> = {}): AggQuality => ({
  tasksScanned: 0,
  tasksUnattributed: 0,
  buyers: 0,
  ...over,
});

console.log('\n=== healthy day ===');
assert(
  checkRollupQuality(q({ tasksScanned: 8, buyers: 8 })).length === 0,
  'tasks all paid -> no problem reported',
);
assert(
  checkRollupQuality(q()).length === 0,
  'a day with no tasks at all is not an anomaly (weekend / no sales)',
);

console.log('\n=== the exact signature of bug F ===');
{
  const problems = checkRollupQuality(q({ tasksScanned: 8, buyers: 0 }));
  assert(problems.length === 1, 'tasks recorded but zero buyers is flagged');
  assert(/buyers=0/.test(problems[0]), 'message names the buyers metric');
  assert(/8 task/.test(problems[0]), 'message quotes how many tasks were seen');
}

console.log('\n=== silent attribution loss ===');
{
  const problems = checkRollupQuality(q({ tasksScanned: 10, tasksUnattributed: 3, buyers: 10 }));
  assert(problems.length === 1, 'unattributed tasks are flagged');
  assert(/3\/10/.test(problems[0]), 'message quotes the ratio');
  assert(/30%/.test(problems[0]), 'message quotes the percentage');
  assert(/moderatorId/.test(problems[0]), 'message names the field to check');
}

console.log('\n=== both problems at once ===');
assert(
  checkRollupQuality(q({ tasksScanned: 5, tasksUnattributed: 5, buyers: 0 })).length === 2,
  'both anomalies are reported independently',
);

console.log('\n=== no divide-by-zero ===');
assert(
  checkRollupQuality(q({ tasksScanned: 0, tasksUnattributed: 2 })).length === 1,
  'unattributed with zero scanned does not throw',
);

console.log(`\n${'='.repeat(50)}`);
console.log(`  passed: ${passed}   failed: ${failed}`);
console.log('='.repeat(50));
if (failed > 0) process.exit(1);
