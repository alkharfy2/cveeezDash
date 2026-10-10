// Run: npx tsx src/lib/__tests__/missing-index-fallback.test.ts
import assert from 'node:assert/strict';
import { isMissingIndexError, isFirestoreQuotaError } from '../firestore-errors';
import { effectivePolicy, listPolicyVersions } from '../kpi/server/policy-store';
import { readLatestAssessments } from '../kpi/server/assessment-store';
import { KPI_DICTIONARY, FALLBACK_POLICY_ID } from '../kpi/dictionary';

const missingIndex = Object.assign(new Error('9 FAILED_PRECONDITION: The query requires an index. You can create it here: https://console.firebase.google.com/...'), { code: 9 });
const quota = Object.assign(new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.'), { code: 8 });
const otherPrecondition = Object.assign(new Error('9 FAILED_PRECONDITION: transaction aborted'), { code: 9 });

async function main() {
  assert.equal(isMissingIndexError(missingIndex), true);
  assert.equal(isMissingIndexError(quota), false);
  assert.equal(isMissingIndexError(otherPrecondition), false, 'only the missing-index precondition falls back');
  assert.equal(isFirestoreQuotaError(missingIndex), false);

  // A query object whose get() rejects with the given error, whatever chain is built on it.
  const failingDb = (error: Error) => {
    const query: Record<string, unknown> = {};
    for (const method of ['where', 'orderBy', 'limit']) query[method] = () => query;
    query.get = () => Promise.reject(error);
    return { collection: () => query } as never;
  };
  const policy = await effectivePolicy(failingDb(missingIndex), '2026-10');
  assert.equal(policy.id, FALLBACK_POLICY_ID);
  assert.equal(policy.dictionary, KPI_DICTIONARY);
  assert.deepEqual(await listPolicyVersions(failingDb(missingIndex)), []);
  assert.deepEqual(await readLatestAssessments(failingDb(missingIndex), '2026-10', 'u1'), []);
  await assert.rejects(() => effectivePolicy(failingDb(quota), '2026-10'), /RESOURCE_EXHAUSTED/, 'other errors still surface');
  await assert.rejects(() => readLatestAssessments(failingDb(quota), '2026-10', 'u1'), /RESOURCE_EXHAUSTED/);
  console.log('✓ missing-index fallback: policy → in-code dictionary, latest attempts → none; other errors surface');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
