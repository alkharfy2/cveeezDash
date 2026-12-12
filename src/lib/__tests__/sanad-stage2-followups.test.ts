import './sanad-test-guard';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Firestore } from 'firebase-admin/firestore';
import { normalizePosting } from '../sanad/jobs/normalize';
import { classifyRole } from '../sanad/jobs/roles';
import { closePosting, upsertPosting } from '../sanad/jobs/store';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { loadRecentMatchJobs } from '../sanad/match/pool';
import { evaluateRequirements } from '../sanad/match/requirements';
import type { SanadMatchProfile } from '../sanad/match/types';

const NOW = Date.parse('2026-12-05T10:00:00Z');
const opts = { nowMs: NOW, holidays: new Set<string>(), mx: { 'recruiter.test': 'ok' as const } };
type Doc = Record<string, unknown>;
type Ref = { path: string };

/** In-memory transaction writes and field-mask projection; no Firestore service needed. */
function storage() {
  const docs = new Map<string, Doc>();
  const writes: { kind: 'set' | 'update'; path: string; value: Doc }[] = [];
  const tx = {
    get: async (ref: Ref) => ({ exists: docs.has(ref.path), data: () => structuredClone(docs.get(ref.path)) }),
    set: (ref: Ref, value: Doc, options?: { merge?: boolean }) => {
      writes.push({ kind: 'set', path: ref.path, value });
      docs.set(ref.path, options?.merge ? { ...docs.get(ref.path), ...value } : value);
    },
    update: (ref: Ref, value: Doc) => {
      writes.push({ kind: 'update', path: ref.path, value });
      const doc = structuredClone(docs.get(ref.path)!);
      for (const [key, item] of Object.entries(value)) {
        const parts = key.split('.');
        let target = doc;
        for (const part of parts.slice(0, -1)) target = target[part] as Doc;
        target[parts.at(-1)!] = item;
      }
      docs.set(ref.path, doc);
    },
  };
  const db = {
    doc: (path: string) => ({ path }),
    runTransaction: async <T,>(fn: (transaction: typeof tx) => Promise<T>) => fn(tx),
    collection: (name: string) => {
      let fields: string[] = [];
      const query = {
        where: () => query, orderBy: () => query, limit: () => query,
        select: (...mask: string[]) => { fields = mask; return query; },
        get: async () => {
          const selected = [...docs].filter(([path]) => path.startsWith(`${name}/`)).map(([path, data]) => ({
            id: path.slice(name.length + 1),
            data: () => Object.fromEntries(fields.filter(field => field in data).map(field => [field, data[field]])),
          }));
          return { docs: selected, size: selected.length };
        },
      };
      return query;
    },
  } as unknown as Firestore;
  return { db, docs, writes };
}

function posting(sourceJobId: string, employerName: string | null) {
  return normalizePosting({
    source: 'jsearch', sourceJobId, observedAtMs: NOW, title: 'Accountant', employerName,
    employerWebsite: 'https://recruiter.test', publisher: null, locationText: 'Cairo',
    description: 'Acme is hiring. Send CV to hr@recruiter.test',
    ageLabel: null, postedAtMs: NOW - 3_600_000, applyOptions: [], applyLink: null,
  });
}

test('technical office architects remain construction architects', () => {
  assert.equal(classifyRole('Technical Office Architect'), 'eng_architect');
  assert.equal(classifyRole('Architect - Technical Office'), 'eng_architect');
  assert.notEqual(classifyRole('Technical Architect'), 'eng_architect');
});

test('closing twice with a later clock writes each document only once', async () => {
  const s = storage(), result = await upsertPosting(s.db, posting('closed', 'Acme'), opts);
  s.writes.length = 0;
  await closePosting(s.db, 'jsearch', 'closed', NOW + 1000);
  await closePosting(s.db, 'jsearch', 'closed', NOW + 2000);
  const post = s.docs.get(`sanad_postings/${result.postingId}`)!;
  const vacancy = s.docs.get(`sanad_vacancies/${result.vacancyId}`)!;
  assert.equal(post.closedAtMs, NOW + 1000);
  assert.equal(vacancy.eligible, false);
  assert.deepEqual(s.writes.map(write => write.path).sort(), [
    `sanad_postings/${result.postingId}`, `sanad_vacancies/${result.vacancyId}`,
  ].sort());
});

test('only confidential vacancy descriptions are stored and used for employer matching', async () => {
  // Website-based identity is independently corroborated, including for unnamed members.
  const corroboratedOpts = { ...opts, curatedKnown: true };
  const s = storage(), named = posting('named', 'Acme');
  const result = await upsertPosting(s.db, named, corroboratedOpts);
  const path = `sanad_vacancies/${result.vacancyId}`;
  assert.equal(s.docs.get(path)!.description, null);
  assert.equal(s.docs.get(path)!.applyEmail, 'hr@recruiter.test');
  s.writes.length = 0;
  const edited = { ...named, description: `${named.description}. Updated duties.` };
  await upsertPosting(s.db, edited, { ...corroboratedOpts, nowMs: NOW + 1 });
  assert.equal(s.docs.get(`sanad_postings/${result.postingId}`)!.description, edited.description);
  const vacancyWrites = s.writes.filter(write => write.path === path);
  assert.equal(vacancyWrites.length, 1);
  assert.equal(vacancyWrites[0].kind, 'update');
  assert.deepEqual(Object.keys(vacancyWrites[0].value).sort(), [
    'lastSeenMs', `members.${result.postingId}.lastSeenMs`,
  ].sort(), 'description-only edits use the timestamp shortcut');
  const unnamedMember = await upsertPosting(s.db, posting('unnamed-member', null), corroboratedOpts);
  assert.equal(unnamedMember.vacancyId, result.vacancyId);
  assert.equal(s.docs.get(path)!.description, null, 'a named member makes the resulting vacancy nonconfidential');

  const confidential = storage(), p = posting('confidential', null);
  const saved = await upsertPosting(confidential.db, p, corroboratedOpts);
  assert.equal(confidential.docs.get(`sanad_vacancies/${saved.vacancyId}`)!.description, p.description);
  const { jobs } = await loadRecentMatchJobs(confidential.db, NOW);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].description, p.description);
  assert.equal(jobs[0].employer.confidential, true);
  const profile: SanadMatchProfile = {
    id: 'customer', track: 'accounting', roleIds: ['acc_general'], years: 4,
    city: { governorate: 'cairo', metro: 'greater_cairo' }, restrictToGovernorate: false,
    gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], certificatesComplete: true,
    skills: [], currentEmployer: 'Acme', excludedEmployers: [], answers: {},
  };
  const employer = evaluateRequirements(profile, jobs[0], { nowMs: NOW, policy: DEFAULT_MATCH_POLICY })
    .checks.find(check => check.id === 'employer');
  assert.equal(employer?.code, 'current_employer');
  assert.equal(employer?.status, 'fail');
});
