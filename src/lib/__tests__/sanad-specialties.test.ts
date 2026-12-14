import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { matchJobFromVacancy } from '../sanad/match/job';
import { SanadMatchProfileSchema } from '../sanad/match/types';
import { ROLE_LABEL_AR } from '../sanad/match/reasons';
import { normalizePosting } from '../sanad/jobs/normalize';
import { jobKeywords } from '../sanad/cv/job-brief';
import { JSEARCH_SEED_ROLE_IDS, SANAD_ROLES } from '../sanad/jobs/roles';
import { WUZZUF_QUERY_ROLE_IDS } from '../sanad/jobs/collect-apify';
import { TANQEEB_ROLE_SLUGS } from '../sanad/sources/tanqeeb';

async function main() {
  const specialties = {
    eng_agri: 'مهندس زراعي', eng_telecom: 'مهندس اتصالات', eng_interior: 'مهندس ديكور وتشطيبات',
    eng_automation: 'مهندس ميكاترونكس وتحكم', eng_industrial: 'مهندس صناعي',
  } as const;
  for (const id of Object.keys(specialties) as (keyof typeof specialties)[]) {
    const title = SANAD_ROLES[id].queryEn;
    assert.equal(ROLE_LABEL_AR[id], specialties[id]);
    const normalized = normalizePosting({
      source: 'telegram', sourceJobId: id, observedAtMs: 0, title, description: title,
      employerName: null, employerWebsite: null, publisher: null, locationText: 'Cairo',
      ageLabel: null, postedAtMs: null, applyOptions: [], applyLink: null,
    });
    assert.equal(normalized.roleId, id); assert.equal(normalized.track, 'engineering');
    const job = matchJobFromVacancy(id, { roleId: id, title });
    assert.equal(job.roleId, id); assert.equal(job.track, 'engineering');
    assert(jobKeywords(title, '', [id]).roleTerms.includes(title));
    assert.deepEqual(TANQEEB_ROLE_SLUGS[id], TANQEEB_ROLE_SLUGS.eng_site, 'reuse verified broad listings');
  }
  // The current classifier wins when it recognises a title; unreadable titles keep their stored role.
  const oldJob = matchJobFromVacancy('legacy-industrial', { title: 'Industrial Engineer', roleId: 'eng_production' });
  assert.equal(oldJob.roleId, 'eng_industrial'); assert.equal(oldJob.track, 'engineering');
  const unreadable = matchJobFromVacancy('legacy-unreadable', { title: 'Synthetic unknown job', roleId: 'eng_production' });
  assert.equal(unreadable.roleId, 'eng_production'); assert.equal(unreadable.track, 'engineering');

  const searchRoles = ['eng_interior', 'eng_automation', 'eng_industrial'] as const;
  for (const id of searchRoles) {
    assert((JSEARCH_SEED_ROLE_IDS as readonly string[]).includes(id));
    assert((WUZZUF_QUERY_ROLE_IDS as readonly string[]).includes(id));
  }

  // Stage 2 #9: each specialty reaches the existing budgeted collector in both pools.
  const require = createRequire(resolve('package.json'));
  const collectPath = require.resolve(resolve('src/lib/sanad/jobs/collect.ts'));
  const previewPath = require.resolve(resolve('src/lib/sanad/funnel/preview.ts'));
  require(collectPath);
  const collectModule = require.cache[collectPath]!, originalCollect = collectModule.exports;
  const originalPreview = require.cache[previewPath];
  const calls: import('../sanad/jobs/collect').CollectDeps[] = [];
  collectModule.exports = { ...originalCollect, collectSeed: async (deps: import('../sanad/jobs/collect').CollectDeps) => {
    calls.push(deps); return { fetched: 1, stoppedBy: null };
  } };
  delete require.cache[previewPath];
  try {
    const { buildFreePreview } = require(previewPath) as typeof import('../sanad/funnel/preview');
    for (const pool of ['free', 'paid'] as const) for (const roleId of searchRoles) {
      const unexpectedReads: string[] = [];
      const query = {
        where() { return query; }, orderBy() { return query; }, limit() { return query; }, select() { return query; },
        async get() { return { docs: [], size: 0 }; },
      };
      const db = {
        doc(path: string) {
          if (!['sanad_config/match', 'sanad_config/holidays'].includes(path)) unexpectedReads.push(path);
          return { get: async () => ({ exists: false, data: () => undefined }) };
        },
        collection(name: string) {
          if (name !== 'sanad_vacancies') unexpectedReads.push(name);
          return query;
        },
      } as unknown as Firestore;
      const profile = SanadMatchProfileSchema.parse({
        id: 'specialty-preview', track: 'engineering', roleIds: [roleId], years: 3,
        city: { governorate: 'cairo', metro: 'greater_cairo' }, restrictToGovernorate: false,
        gender: null, militaryStatus: null, nationality: null, certificates: [], certificatesComplete: false,
        skills: [], currentEmployer: null, excludedEmployers: [], answers: {},
      });
      const before = calls.length;
      const result = await buildFreePreview({ db, nowMs: 0, pool, search: {
        apiKeys: ['synthetic'], fetchImpl: async () => assert.fail('collector is stubbed'),
      } }, profile);
      assert.equal(result.searchedPairs, 1); assert.equal(result.cacheOnly, false);
      const called = calls[before]; assert(called); assert.deepEqual(called.seed, [{ roleId, cityId: 'greater_cairo' }]);
      assert.equal(called.pool, pool);
      assert.deepEqual(unexpectedReads, [], 'no search claims or budget reads');
    }
  } finally {
    collectModule.exports = originalCollect;
    delete require.cache[previewPath];
    if (originalPreview) require.cache[previewPath] = originalPreview;
  }
  console.log('✓ specialties: intake, stored roles, matching schemas, labels, keywords and bounded preview searches');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
