import './sanad-test-guard';
import assert from 'node:assert/strict';
import { planAllocations, planAllocationBatch, type AllocationPlanInput, type AllocationJob, type AllocationProfile } from '../sanad/alloc/batch';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { rankProfilesForJob } from '../sanad/match/rank';
import type { SanadMatchJob, SanadMatchProfile } from '../sanad/match/types';
import { jobDisplay, allocationCustomerLabel } from '../sanad/alloc/presentation';

const nowMs = Date.parse('2026-11-23T10:00:00+02:00'), policy = { ...DEFAULT_MATCH_POLICY }, DAY = 86_400_000;
function profile(id: string, patch: Partial<SanadMatchProfile> = {}, scope: 'live' | 'test' = 'live'): AllocationProfile {
  return { convId: id, scope, emailAllowed: true, dayRemaining: 5, blockedEmployerRoles: new Set(), profile: {
    id, track: 'accounting', roleIds: ['acc_general', 'acc_cost'], years: 4,
    city: { governorate: 'cairo', metro: 'greater_cairo' }, restrictToGovernorate: false,
    gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], certificatesComplete: false,
    skills: ['excel', 'odoo'], currentEmployer: null, excludedEmployers: [], answers: {}, ...patch,
  } };
}
function job(id: string, patch: Partial<SanadMatchJob> = {}, employerId = `employer-${id}`): AllocationJob {
  return { canonicalEmployerId: employerId, email: { sourcePostingId: `email-${id}`, inbox: 'hr@example.test' },
    kit: { sourcePostingId: `kit-${id}` }, needsApproval: false, slotsLeft: { live: 3, test: 3 }, heldBy: { live: [], test: [] }, job: {
      vacancyId: id, title: 'محاسب', roleId: 'acc_general', track: 'accounting',
      place: { governorate: 'cairo', metro: 'greater_cairo', nonEgypt: false, conflict: false },
      seniority: 'mid_3_5', earliestMs: nowMs - 3600_000, eligible: true, eligibleEmail: true, eligibleKit: true,
      ambiguousIdentity: false, employer: { id: employerId, nameKeys: ['synthetic company'], confidential: false },
      requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
        minYears: 3, maxYears: 5, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] },
      skills: ['excel', 'odoo'], specializations: [], ...patch,
    } };
}
function input(profiles: AllocationProfile[], jobs: AllocationJob[]): AllocationPlanInput {
  const caps = Object.fromEntries(jobs.map(j => [`${j.canonicalEmployerId}|${j.job.roleId}`, 3]));
  return { profiles, jobs, backstopLeft: { live: { ...caps }, test: { ...caps } }, nowMs, policy };
}
const single = profile('one'); single.dayRemaining = 1;
const better = job('better'), lower = job('lower', { skills: ['sap'] });
assert.equal(planAllocations(input([single], [lower, better]))[0].vacancyId, 'better', 'global score wins over job traversal');
const five = [profile('a'), profile('b', { skills: ['excel'] }), profile('c', { skills: [] }), profile('d'), profile('e', { skills: ['excel'] })];
const vacancy = job('top-three');
const ranked = rankProfilesForJob(vacancy.job, five.map(p => p.profile), { nowMs, policy });
const top = planAllocations(input(five, [vacancy]));
assert.deepEqual(top.map(a => a.convId), ranked.slice(0, 3).map(r => r.profileId));
assert.deepEqual(top.map(a => a.score), ranked.slice(0, 3).map(r => r.score!.score));
assert.deepEqual(top.map(a => a.rank), [1, 2, 3]);
assert.deepEqual(top[0], { convId: ranked[0].profileId, scope: 'live', vacancyId: 'top-three', channel: 'email',
  sourcePostingId: 'email-top-three', score: ranked[0].score!.score, tieBreak: ranked[0].tieBreak,
  policyVersion: policy.version, rank: 1, needsApproval: false, employerId: 'employer-top-three', roleId: 'acc_general' });
const fresh = job('fresh-low', { skills: ['sap'] }), stale = job('stale-high', { earliestMs: nowMs - 7 * DAY });
assert.equal(planAllocations(input([single], [stale, fresh]))[0].vacancyId, 'fresh-low');
const expired = job('expired', { earliestMs: nowMs - 11 * DAY });
assert.equal(planAllocations(input([single], [expired])).length, 0);
assert.equal(planAllocations(input([single], [job('undated', { earliestMs: null })])).length, 0);
const sharedOne = job('shared-low', { skills: ['sap'] }, 'shared'), sharedTwo = job('shared-high', {}, 'shared');
assert.deepEqual(planAllocations(input([profile('one')], [sharedOne, sharedTwo])).map(a => a.vacancyId), ['shared-high']);
const blocked = profile('blocked'); blocked.blockedEmployerRoles.add('shared|acc_general');
assert.equal(planAllocations(input([blocked], [sharedOne, sharedTwo])).length, 0);
const noConsent = profile('no-consent'); noConsent.emailAllowed = false;
const kitPlan = planAllocations(input([noConsent], [better]));
assert.equal(kitPlan[0].channel, 'kit'); assert.equal(kitPlan[0].sourcePostingId, 'kit-better');
assert.equal(planAllocations(input([noConsent], [{ ...better, kit: null }])).length, 0);
assert.equal(planAllocations(input([single], [{ ...better, email: null }]))[0].channel, 'kit');
const scoped = job('scoped'); scoped.slotsLeft = { live: 1, test: 1 };
const scopes = input([profile('live'), profile('test', {}, 'test')], [scoped]);
assert.equal(planAllocations(scopes).length, 2);
scopes.backstopLeft.live['employer-scoped|acc_general'] = 0;
assert.deepEqual(planAllocations(scopes).map(a => a.scope), ['test']);
const held = job('held'); held.heldBy.live = ['holder'];
assert.equal(planAllocations(input([profile('holder')], [held])).length, 0);
const noDay = profile('full'); noDay.dayRemaining = 0;
assert.equal(planAllocations(input([noDay], [better])).length, 0);
assert.equal(planAllocationBatch(input([noDay], [better])).candidatePairs, 1);
const refused: Record<string, Record<string, number>> = {};
for (const candidate of [input([noDay], [better]), input([noConsent], [{ ...better, kit: null }]), input([blocked], [sharedOne])]) {
  planAllocationBatch({ ...candidate, onRefusal: (convId, reason) => {
    const counts = refused[convId] ??= {}; counts[reason] = (counts[reason] ?? 0) + 1;
  } });
}
assert.deepEqual(refused, { full: { customer_day_cap: 1 }, 'no-consent': { no_channel: 1 }, blocked: { employer_reapply: 1 } });
assert.equal(planAllocations(input([single], [job('ambiguous', { ambiguousIdentity: true })])).length, 0);
console.log('✓ global greedy score, top three and ties, freshness, employer-role guards, channels and scope caps');

let seed = 0xabc123;
function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const n = seed % (i + 1); [copy[n], copy[i]] = [copy[i], copy[n]];
  }
  return copy;
}
const varied = input([...five, profile('test', {}, 'test')], [better, lower, sharedOne, sharedTwo, fresh, stale, expired]);
const before = structuredClone(varied), expected = planAllocations(varied);
for (let i = 0; i < 20; i++) assert.deepEqual(planAllocations({ ...varied, profiles: shuffle(varied.profiles), jobs: shuffle(varied.jobs) }), expected);
assert.deepEqual(varied, before, 'planner never mutates input capacity or sets');
for (const j of varied.jobs) j.rankedProfiles = rankProfilesForJob(j.job, varied.profiles.map(p => p.profile), varied);
assert.deepEqual(planAllocations(varied), expected, 'snapshot ranking cache preserves exact output');
assert.equal(jobDisplay({ ...better.job, employer: { ...better.job.employer, confidential: true } }).employerName, null);
const display = JSON.stringify(allocationCustomerLabel({ sim: { staffUid: 'staff', label: 'Test 01012345678 person@example.test', moderatorActive: true } }));
assert(!display.includes('01012345678')); assert(!display.includes('person@example.test'));
assert.deepEqual(allocationCustomerLabel({ gateway: { conversationId: 'gateway_opaque', session: 'session99' } }),
  { kind: 'gateway', gatewayConversationId: 'gateway_opaque', session: 'session99' });
console.log('✓ stable content/order across 20 permutations, immutable capacities, cached matching and private display fields');
