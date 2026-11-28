import './sanad-test-guard';
import assert from 'node:assert/strict';
import { dailySimFixtures } from '../sanad/daily/sim-fixtures';
import { jobVisible, simulatorJobScope } from '../sanad/jobs/visibility';
import { judgeFreshness } from '../sanad/jobs/dates';
import { matchJobFromVacancy } from '../sanad/match/job';
import { allocationEligible, matchJob } from '../sanad/match/rank';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import type { SanadMatchProfile } from '../sanad/match/types';
import { sanadLog } from '../sanad/redact';

// Case: synthetic visibility excludes only explicit true and permits legacy real documents.
for (const synthetic of [undefined, false, null, 'true', 1]) assert(jobVisible({ synthetic }));
assert(!jobVisible(undefined));
assert(!jobVisible({ synthetic: true }));
assert(jobVisible({ synthetic: true }, true));
assert(!jobVisible(undefined, true));

// Case: synthetic allocation access requires both test scope and simulator transport.
for (const scope of ['live', 'test', 'unknown']) for (const transport of ['gateway', 'sim', undefined]) {
  assert.equal(simulatorJobScope(scope, transport), scope === 'test' && transport === 'sim');
  assert.equal(jobVisible({ synthetic: true }, simulatorJobScope(scope, transport)), scope === 'test' && transport === 'sim');
}

// Case: six stable fictional public fixtures remain fresh and pass real allocation matching.
const nowMs = Date.parse('2026-11-23T08:00:00Z'), fixtures = dailySimFixtures(nowMs), later = dailySimFixtures(nowMs + 86_400_000);
assert.equal(fixtures.length, 6);
assert.equal(new Set(fixtures.map(f => f.id)).size, 6);
assert.deepEqual(fixtures.map(f => [f.id, f.postingId, f.employerId]), later.map(f => [f.id, f.postingId, f.employerId]));
assert.deepEqual(new Set(fixtures.map(f => f.posting.channel)), new Set(['email', 'site']));
assert.deepEqual(new Set(fixtures.map(f => f.vacancy.governorate)), new Set(['cairo', 'giza']));
for (const [i, f] of fixtures.entries()) {
  for (const id of [f.id, f.postingId, f.employerId]) assert(id.startsWith('simfx_'));
  for (const doc of [f.vacancy, f.posting, f.employer]) {
    assert.equal(doc.synthetic, true); assert.equal(doc.dataClass, 'public');
  }
  assert.match(f.posting.employerName, /^Fictional /);
  if (f.posting.applyEmail) {
    assert.equal(f.posting.applyEmail.split('@')[1], 'example.com');
    assert(f.posting.description.includes(f.posting.applyEmail));
  }
  if (f.posting.applyUrl) assert.equal(new URL(f.posting.applyUrl).hostname, 'example.com');
  assert.equal(f.posting.vacancyId, f.id);
  assert.equal(f.vacancy.members[f.postingId].channel, f.posting.channel);
  assert.equal(f.vacancy.memberCount, 1);
  assert.equal(f.vacancy.eligibleEmail, f.posting.channel === 'email');
  assert.equal(f.vacancy.eligibleKit, f.posting.channel === 'site');
  assert.deepEqual(f.vacancy.dispositions, [f.posting.disposition]);
  assert(judgeFreshness(f.vacancy.earliestMs, nowMs).fresh);
  assert(later[i].vacancy.earliestMs! > f.vacancy.earliestMs!);
  const profile: SanadMatchProfile = { id: 'simulator', track: f.vacancy.track, roleIds: [f.vacancy.roleId], years: 4,
    city: { governorate: f.vacancy.governorate, metro: 'greater_cairo' }, restrictToGovernorate: false,
    gender: null, militaryStatus: null, nationality: null, certificates: [], certificatesComplete: false, skills: [],
    currentEmployer: null, excludedEmployers: [], answers: {} };
  const job = matchJobFromVacancy(f.id, f.vacancy);
  assert(allocationEligible(matchJob(profile, job, { nowMs, policy: DEFAULT_MATCH_POLICY }), DEFAULT_MATCH_POLICY), f.id);
}
sanadLog.info('sim-fixtures-test', 'Passed: visibility, simulator scope, stable fictional shapes and real matching');
