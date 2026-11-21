import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { DEMO_MATCH_PROFILES, DEMO_PROFILE_LABEL_AR } from '../sanad/match/fixtures';
import { buildMatchPreview } from '../sanad/match/preview-report';
import { SanadMatchProfileSchema } from '../sanad/match/types';
import type { JobRequirements } from '../sanad/jobs/vocab';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-22T10:00:00+02:00');
const requirements = (over: Partial<JobRequirements> = {}): JobRequirements => ({
  version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
  minYears: 1, maxYears: 4, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [],
  ...over,
});
const vacancy = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  title: 'وظيفة تجريبية', roleId: 'acc_cost', governorate: 'giza', metro: 'greater_cairo',
  seniority: 'junior_1_3', lastSeenMs: NOW, earliestMs: NOW - 3_600_000,
  eligible: true, eligibleEmail: true, eligibleKit: true, ambiguousIdentity: false,
  employerId: 'synthetic_employer', employerNameKeys: ['synthetic employer'],
  nonEgypt: false, placeConflict: false, requirements: requirements(), skills: ['excel', 'odoo'],
  // The preview must never need this potentially large pool-only field.
  members: { unused: { privatePoolField: 'not needed by matching' } },
  ...over,
});

async function main() {
  assert.equal(DEMO_MATCH_PROFILES.length, 5);
  assert.equal(new Set(DEMO_MATCH_PROFILES.map((p) => p.id)).size, 5);
  for (const profile of DEMO_MATCH_PROFILES) {
    assert.ok(profile.id.startsWith('demo_'));
    assert.ok(SanadMatchProfileSchema.safeParse(profile).success, profile.id);
    assert.ok(DEMO_PROFILE_LABEL_AR[profile.id]);
    assert.equal(profile.currentEmployer, null);
    assert.deepEqual(profile.excludedEmployers, []);
    assert.deepEqual(profile.answers, {});
  }
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('- skipped: FIRESTORE_EMULATOR_HOST not set (run `npm run test:emu`)');
    return;
  }
  const projectId = `demo-sanad-match-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId }, projectId);
  const db = getFirestore(app);
  try {
    const docs: Record<string, Record<string, unknown>> = {
      cost_a: vacancy(),
      cost_b: vacancy({ eligibleEmail: false }),
      confidential: vacancy({ employerNameKeys: [] }),
      requirements_null: vacancy({ requirements: null }),
      needs_question: vacancy({ requirements: requirements({ other: [{ field: 'other', text: 'العمل بنظام الورديات' }] }) }),
      // A stored vacancy from before requirements, skills and employer-name evidence existed.
      legacy: {
        title: 'وظيفة قديمة الصيغة', roleId: 'eng_civil', governorate: 'cairo', metro: 'greater_cairo',
        lastSeenMs: NOW, earliestMs: NOW - 3_600_000, eligible: true, eligibleKit: true,
      },
      female_civil: vacancy({ roleId: 'eng_civil', governorate: 'cairo', requirements: requirements({ gender: 'female' }) }),
      abroad: vacancy({ roleId: 'eng_civil', governorate: 'cairo', nonEgypt: true }),
      stale: vacancy({ lastSeenMs: NOW - 11 * DAY, earliestMs: NOW - 11 * DAY }),
    };
    const batch = db.batch();
    for (const [id, data] of Object.entries(docs)) batch.set(db.doc(`sanad_vacancies/${id}`), data);
    batch.set(db.doc('sanad_config/match'), { minScore: 60 });
    await batch.commit();

    const first = await buildMatchPreview(db, NOW);
    const second = await buildMatchPreview(db, NOW);
    assert.deepEqual(second, first, 'same documents and clock produce the exact same report, including ties');
    assert.equal(first.generatedAtMs, NOW);
    assert.equal(first.policy.minScore, 60);
    assert.equal(first.vacanciesRead, Object.keys(docs).length - 1, 'stale documents are excluded by the query');
    assert.ok(first.profiles.every((p) => !p.top.some((j) => j.vacancyId === 'stale')));
    assert.equal((await buildMatchPreview(db, NOW, { limit: 2 })).vacanciesRead, 2, 'optional query bound is applied');

    const civil = first.profiles.find((p) => p.profileId === 'demo_civil_4y')!;
    assert.equal(civil.inRole, 3);
    assert.deepEqual(civil.excluded, [
      { code: 'gender_mismatch', count: 1, reason: 'طالبين بنات بس' },
      { code: 'location_abroad', count: 1, reason: 'الشغل برّه مصر' },
    ], 'only in-role failures count, ordered by count then code');
    assert.equal(civil.previewCount, 1, 'legacy fields remain usable for preview');
    assert.equal(civil.allocationCount, 0, 'legacy unknown requirements/identity block allocation');
    assert.deepEqual(civil.unknowns, [{ key: 'job_data', count: 1, question: null }]);

    const cost = first.profiles.find((p) => p.profileId === 'demo_cost_acc_2y')!;
    assert.equal(cost.inRole, 5);
    assert.equal(cost.previewCount, 5, 'null requirements still count in preview');
    assert.equal(cost.allocationCount, 3, 'null requirements and unanswered questions cannot allocate');
    assert.equal(cost.top.length, 5);
    assert.deepEqual(cost.excluded, []);
    assert.deepEqual(cost.top.find((j) => j.vacancyId === 'confidential')!.approval, ['confidential_employer']);
    assert.equal(cost.top.find((j) => j.vacancyId === 'requirements_null')!.verdict, 'unknown');
    assert.equal(cost.top.find((j) => j.vacancyId === 'cost_a')!.channel, 'email', 'email takes precedence over kit');
    assert.equal(cost.top.find((j) => j.vacancyId === 'cost_b')!.channel, 'kit');
    assert.ok(cost.top.slice(0, 3).every((j) => j.verdict === 'pass'), 'confirmed matches rank before unknowns');
    assert.ok(cost.unknowns.some((u) => u.key === 'job_data' && u.count === 1 && u.question === null));
    const question = cost.unknowns.find((u) => u.key.startsWith('req:'))!;
    assert.equal(question.count, 1);
    assert.equal(question.question, cost.top.find((j) => j.vacancyId === 'needs_question')!.questions[0]);
    assert.ok(question.question?.includes('العمل بنظام الورديات'));
    console.log('✓ match preview: synthetic schemas, bounded read, deterministic ranking, exclusions, approval and unknowns');
  } finally {
    await deleteApp(app);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
