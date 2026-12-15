import './sanad-test-guard';
import assert from 'node:assert/strict';
import { aggregateMembers, type VacancyMember } from '../sanad/jobs/store';
import type { JobRequirements } from '../sanad/jobs/vocab';

function requirements(patch: Partial<JobRequirements> = {}): JobRequirements {
  return {
    version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
    minYears: null, maxYears: null, certificates: [], preferredCertificates: [], residency: null,
    other: [], conflicts: [], ...patch,
  };
}
function member(patch: Partial<VacancyMember> = {}): VacancyMember {
  return {
    disposition: 'email_auto', channel: 'email', earliestMs: 100, lastSeenMs: 200, ambiguous: false,
    requirements: requirements(), seniority: 'unspecified', skills: [], employerNameKey: 'acme', ...patch,
  };
}
function permutations<T>(items: readonly T[]): T[][] {
  return items.length === 0 ? [[]] : items.flatMap((item, i) =>
    permutations(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]));
}

async function main(): Promise<void> {
  const clean = member({ applyEmail: 'jobs@synthetic.test', applyUrl: 'https://synthetic.test/apply/one',
    requirements: requirements({ gender: 'male', minYears: 3, maxYears: 5 }) });
  for (const flag of ['fee_request', 'scam_signals']) {
    const unsafe = member({ disposition: 'drop', channel: null, flags: [flag],
      applyEmail: 'JOBS@synthetic.test', applyUrl: null,
      requirements: requirements({ gender: 'female', minYears: 9, maxYears: 9 }) });
    assert.equal(aggregateMembers({ clean, unsafe }).eligible, false, 'same inbox safety conflict');
    assert.equal(aggregateMembers({ clean, unsafe }).requirements, null, 'conflicting routes supply no requirements');
    assert.equal(aggregateMembers({ clean, unsafe: { ...unsafe, applyEmail: null,
      applyUrl: 'https://synthetic.test/apply/one#details' } }).eligible, false, 'same site route safety conflict');
    assert.equal(aggregateMembers({ clean, unsafe: { ...unsafe, applyEmail: 'other@synthetic.test' } }).eligible, true,
      'an unrelated unsafe route does not poison the vacancy');
    assert.deepEqual(aggregateMembers({ clean, unsafe: { ...unsafe, applyEmail: 'other@synthetic.test' } }).requirements,
      clean.requirements, 'an unrelated dropped member never contributes requirements');
  }
  assert.equal(aggregateMembers({ clean, dropped: member({ disposition: 'drop',
    applyEmail: clean.applyEmail, reasons: ['no_apply_route'] }) }).eligible, true, 'generic drop is not safety evidence');
  const legacy = member();
  delete legacy.requirements;
  delete legacy.seniority;
  for (const disposition of ['email_auto', 'email_needs_approval', 'kit'] as const) {
    for (const unknown of [legacy, { ...legacy, requirements: undefined }, { ...legacy, requirements: null }]) {
      assert.equal(aggregateMembers({ legacy: { ...unknown, disposition }, new: member() }).requirements, null);
    }
  }
  console.log('✓ missing, undefined or null requirements on any eligible member keep the aggregate unknown');

  const known = member({ requirements: requirements({ gender: 'male', minYears: 3 }) });
  const another = member({ requirements: requirements({ militaryRequired: true, maxYears: 5 }) });
  assert.deepEqual(aggregateMembers({ known, another }).requirements,
    requirements({ gender: 'male', militaryRequired: true, minYears: 3, maxYears: 5 }));
  assert.deepEqual(aggregateMembers({ empty: member() }).requirements, requirements());
  console.log('✓ all extracted members union their requirements, including known empty requirements');

  // Review round 2, S2#11: the earliest live deadline closes the vacancy; a dropped member's does not.
  assert.equal(aggregateMembers({ a: member({ validThroughMs: 50 }), b: member({ validThroughMs: 30 }), c: member() }).validThroughMs, 30);
  assert.equal(aggregateMembers({ a: member({ validThroughMs: 50 }), d: member({ disposition: 'drop', validThroughMs: 10 }) }).validThroughMs, 50);
  assert.equal('validThroughMs' in aggregateMembers({ a: member() }), false, 'no stated deadline adds no field');

  for (const disposition of ['drop', 'hold'] as const) {
    assert.deepEqual(aggregateMembers({ legacy: { ...legacy, disposition }, known }).requirements, known.requirements);
  }
  assert.equal(aggregateMembers({ legacy: { ...legacy, disposition: 'drop' } }).requirements, null);
  console.log('✓ dropped or held legacy members do not hide eligible members’ known requirements');

  const entries: [string, VacancyMember][] = [
    ['a', member({ disposition: 'email_auto', seniority: 'mid_3_5', earliestMs: 30, lastSeenMs: 60,
      requirements: requirements({ gender: 'male' }), skills: ['excel'], employerNameKey: 'zeta' })],
    ['b', member({ disposition: 'kit', channel: 'site', seniority: 'senior_5_plus', earliestMs: 10, lastSeenMs: 90,
      requirements: requirements({ minYears: 3 }), skills: ['odoo'], employerNameKey: 'acme' })],
    ['c', member({ disposition: 'email_needs_approval', seniority: 'unspecified', earliestMs: null, lastSeenMs: 70,
      ambiguous: true, requirements: requirements({ militaryRequired: true }), employerNameKey: null })],
  ];
  const expected = aggregateMembers(Object.fromEntries(entries));
  const before = structuredClone(entries);
  const orders = permutations(entries);
  assert.equal(orders.length, 6);
  for (const order of orders) {
    const members: Record<string, VacancyMember> = {};
    for (const [id, contribution] of order) members[id] = contribution;
    assert.deepEqual(aggregateMembers(members), expected);
  }
  assert.deepEqual(entries, before);
  assert.equal(expected.seniority, 'unspecified');
  console.log('✓ all 6 insertion permutations yield identical full aggregates; conflicting seniorities are unspecified');

  assert.equal(aggregateMembers({ known: member({ seniority: 'mid_3_5' }), unspecified: member(), legacy }).seniority, 'mid_3_5');
  assert.equal(aggregateMembers({ a: member({ seniority: 'mid_3_5' }), b: member({ seniority: 'mid_3_5' }) }).seniority, 'mid_3_5');
  assert.equal(aggregateMembers({ legacy, unspecified: member() }).seniority, 'unspecified');
  assert.equal(aggregateMembers({ eligible: member({ seniority: 'junior_1_3' }),
    dropped: member({ disposition: 'drop', seniority: 'senior_5_plus' }) }).seniority, 'junior_1_3');
  assert.equal(aggregateMembers({ eligible: member(),
    dropped: member({ disposition: 'drop', seniority: 'senior_5_plus' }) }).seniority, 'unspecified');
  console.log('✓ one distinct known seniority wins; unspecified, legacy and ineligible members add no conflicting band');

  assert.equal(aggregateMembers({ dropped: member({ disposition: 'drop', seniority: 'fresh_grad' }),
    held: member({ disposition: 'hold' }), legacy: { ...legacy, disposition: 'drop' } }).seniority, 'fresh_grad');
  assert.equal(aggregateMembers({ dropped: member({ disposition: 'drop', seniority: 'fresh_grad' }),
    held: member({ disposition: 'hold', seniority: 'senior_5_plus' }) }).seniority, 'unspecified');
  assert.equal(aggregateMembers({ legacy: { ...legacy, disposition: 'drop' } }).seniority, 'unspecified');
  const empty = aggregateMembers({});
  assert.equal(empty.seniority, 'unspecified');
  assert.equal(empty.requirements, null);
  assert.equal(empty.eligible, false);
  assert.ok(Object.values(empty).every((value) => value !== undefined));
  console.log('✓ ineligible-only vacancies fall back to all members; empty aggregates contain no undefined values');
}

main().catch(err => { console.error(err); process.exitCode = 1; });
