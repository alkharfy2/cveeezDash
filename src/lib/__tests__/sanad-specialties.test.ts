import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { buildFreePreview } from '../sanad/funnel/preview';
import { matchJobFromVacancy } from '../sanad/match/job';
import { SanadMatchProfileSchema } from '../sanad/match/types';
import { ROLE_LABEL_AR } from '../sanad/match/reasons';
import { normalizePosting } from '../sanad/jobs/normalize';
import { jobKeywords } from '../sanad/cv/job-brief';
import { BOARD_ROLE_QUERIES, CLASSIFICATION_ONLY_ROLE_IDS, JSEARCH_SEED_ROLE_IDS, SANAD_ROLES } from '../sanad/jobs/roles';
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
  // Stored classifications are authoritative even when new intake would classify the title differently.
  const oldJob = matchJobFromVacancy('legacy-industrial', { title: 'Industrial Engineer', roleId: 'eng_production' });
  assert.equal(oldJob.roleId, 'eng_production'); assert.equal(oldJob.track, 'engineering');

  assert.deepEqual(CLASSIFICATION_ONLY_ROLE_IDS, ['eng_interior', 'eng_automation', 'eng_industrial']);
  for (const id of CLASSIFICATION_ONLY_ROLE_IDS) {
    assert(!(JSEARCH_SEED_ROLE_IDS as readonly string[]).includes(id));
    assert(!(WUZZUF_QUERY_ROLE_IDS as readonly string[]).includes(id));
    assert(!BOARD_ROLE_QUERIES.includes(SANAD_ROLES[id].queryEn));
  }

  // A sparse preview for these specialties must not open a free or paid JSearch top-up.
  for (const pool of ['free', 'paid'] as const) for (const roleId of CLASSIFICATION_ONLY_ROLE_IDS) {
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
    let requests = 0;
    const result = await buildFreePreview({ db, nowMs: 0, pool, search: {
      apiKeys: ['synthetic'], fetchImpl: async () => { requests++; throw new Error('unexpected top-up'); },
    } }, profile);
    assert.equal(result.searchedPairs, 0); assert.equal(requests, 0);
    assert.equal(result.cacheOnly, true);
    assert.deepEqual(unexpectedReads, [], 'no search claims or budget reads');
  }
  console.log('✓ specialties: intake, stored roles, matching schemas, labels, keywords and bounded preview searches');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
