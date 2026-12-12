import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { buildJobBrief, jobTextHash } from '../sanad/cv/job-brief';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { fakeProvider, THROW } from '../sanad/llm/fake';
import type { SanadLlmProvider } from '../sanad/llm/types';
import { sanadLog } from '../sanad/redact';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { sanadLog.info('test', 'Skipped brief store: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: `demo-sanad-brief-${randomUUID().slice(0, 8)}` }, `brief-${randomUUID()}`), db = getFirestore(app);
  const fixture = JOB_POST_FIXTURES[0];
  const post = { title: fixture.title, description: fixture.description, roleId: fixture.roleId,
    track: fixture.track, employerName: fixture.employerName, confidential: fixture.confidential };
  const pref = db.doc('sanad_postings/test'), bref = db.doc('sanad_job_briefs/test');
  try {
    await pref.set(post);
    const fake = fakeProvider(fixture.golden), deps = { db, providers: [fake] };
    const created = await buildJobBrief(deps, 'test', { nowMs: 10 });
    assert.equal(fake.calls.length, 1); assert.equal((await bref.get()).data()?.textHash, created.textHash);
    const before = (await bref.get()).updateTime;
    assert.deepEqual(await buildJobBrief(deps, 'test', { nowMs: 20 }), created);
    assert.equal(fake.calls.length, 1); assert((await bref.get()).updateTime!.isEqual(before!));
    await pref.update({ description: post.description + ' Revit' });
    const changed = await buildJobBrief(deps, 'test', { nowMs: 30 });
    assert.notEqual(changed.textHash, created.textHash); assert(changed.keywords.skillIds.includes('revit')); assert.equal(fake.calls.length, 2);

    // A genuinely newer posting wins, even with a lower worker clock. Old parse finishes last.
    await pref.set(post);
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; }), blocked = new Promise<void>(resolve => { release = resolve; });
    const oldFake = fakeProvider(fixture.golden);
    const slow: SanadLlmProvider = { ...oldFake, async structured(req) {
      entered(); await blocked; return oldFake.structured(req);
    } };
    const oldWork = buildJobBrief({ db, providers: [slow] }, 'test', { nowMs: 1000 });
    await started;
    const newerDescription = post.description + ' Primavera';
    await pref.update({ description: newerDescription });
    const newer = await buildJobBrief(deps, 'test', { nowMs: 1 });
    release();
    assert.deepEqual(await oldWork, newer);
    assert.equal((await bref.get()).data()?.textHash, jobTextHash(newerDescription));
    assert.equal((await bref.get()).data()?.updatedAtMs, 1, 'stale worker never overwrites the newer brief');
    assert.equal(oldFake.calls.length, 1);

    // Concurrent creates/sets are serialized by the transaction and reuse the winning brief.
    await db.doc('sanad_postings/race').set(post);
    const race = await Promise.all([buildJobBrief(deps, 'race', { nowMs: 10 }), buildJobBrief(deps, 'race', { nowMs: 11 })]);
    assert.deepEqual(race[0], race[1]);
    assert.equal((await db.doc('sanad_job_briefs/race').get()).data()?.textHash, created.textHash);
    await db.doc('sanad_postings/fail').set(post);
    const failure = await buildJobBrief({ db, providers: [fakeProvider(THROW)] }, 'fail', { nowMs: 100 });
    assert.equal(failure.parseOk, false); assert(failure.keywords.skillIds.length > 0);
    const unused = fakeProvider(fixture.golden);
    assert.deepEqual(await buildJobBrief({ db, providers: [unused] }, 'fail', { nowMs: 101 }), failure);
    assert.equal(unused.calls.length, 0);
    const recovered = await buildJobBrief({ db, providers: [unused] }, 'fail', { nowMs: 31 * 60_000 });
    assert(recovered.parseOk, 'F7-failed-parse-retries-after-30-minutes'); assert.equal(unused.calls.length, 1);
    await pref.update({ confidential: true, employerName: 'Acme', title: 'Current title' });
    const freshMetadata = await buildJobBrief(deps, 'test', { nowMs: 32 * 60_000 });
    assert.equal(freshMetadata.employerName, null, 'F5-current-confidentiality'); assert.equal(freshMetadata.title, 'Current title');
    await bref.set({ ...freshMetadata, flags: [], safetyRevision: 1 });
    const safetyFake = fakeProvider({ ...fixture.golden, feeRequest: true });
    const safety = await buildJobBrief({ db, providers: [safetyFake] }, 'test', { nowMs: 33 * 60_000 });
    assert.equal(safetyFake.calls.length, 1, 'legacy safety cache reparses without changing the posting');
    assert(safety.flags.includes('fee_request'));
    console.log('✓ emulator: brief create/reuse, invalidation, concurrent creates and stale-worker hash fence');
  } finally { await db.terminate(); await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
