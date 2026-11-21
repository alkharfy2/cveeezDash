// L2 (emulator) + L3 (fake JSearch): the daily refresh stores postings, merges vacancies, never pays
// twice for the same search, never re-anchors ages, and stops at the budget cap.
//   cd C:\cvz; npm run test:emu
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collectSeed } from '../sanad/jobs/collect';
import { claimSearch, finishSearch, resolveEmployer } from '../sanad/jobs/store';
import { buildSupplyReport } from '../sanad/jobs/report';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('- skipped: FIRESTORE_EMULATOR_HOST not set (run `npm run test:emu`)');
    return;
  }
  const fixture = JSON.parse(readFileSync(join(process.cwd(), 'src/lib/__tests__/fixtures/sanad/jsearch-search-v2.json'), 'utf8'));
  // A second publisher's copy of J1: same employer domain, same role, same place → same vacancy.
  const j1 = fixture.data.jobs[0];
  const copy = { ...j1, job_id: 'J1-copy-linkedin', job_publisher: 'LinkedIn', job_posted_at: 'قبل ٣ أيام' };
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    const q = new URL(req.url ?? '/', 'http://x').searchParams.get('query') ?? '';
    const jobs = q.startsWith('accountant') ? [...fixture.data.jobs, copy] : fixture.data.jobs;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'OK', data: { jobs } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jsearch`;
  const app = initializeApp({ projectId: 'demo-sanad' }, `sanad-emu-pool-${Date.now()}`);
  const db = getFirestore(app);
  const NOW = Date.parse('2026-11-22T10:00:00+02:00');
  const seed = [{ roleId: 'acc_general', cityId: 'greater_cairo' }, { roleId: 'eng_civil', cityId: 'greater_cairo' }] as const;
  const caps = { total: 50, freePool: 10, anchorDay: 21 };

  try {
    const run1 = await collectSeed({ db, nowMs: NOW, apiKey: 'k', baseUrl, seed, caps });
    assert.equal(run1.fetched, 2);
    assert.equal(run1.requests, 2, 'one page per pair');
    assert.equal(run1.newPostings, 10, '9 fixture jobs + the LinkedIn copy, stored once each');
    assert.equal(hits, 2);

    // Same employer (domain acme-eg.test) + role + place → ONE vacancy with both postings, oldest date.
    const vac = await db.collection('sanad_vacancies').where('roleId', '==', 'acc_general').where('governorate', '==', 'cairo').get();
    const acme = vac.docs.map((d) => d.data()).find((v) => v.postingIds.length === 2);
    assert.ok(acme, 'J1 and its LinkedIn copy merged into one vacancy');
    const p1 = (await db.doc(`sanad_postings/${acme!.postingIds[0]}`).get()).data()!;
    const p2 = (await db.doc(`sanad_postings/${acme!.postingIds[1]}`).get()).data()!;
    assert.equal(acme!.earliestMs, Math.min(p1.earliestMs, p2.earliestMs), 'vacancy date = oldest posting');
    assert.equal(p1.employerId, p2.employerId);
    // J9 (auditor, same domain) is the same employer but a different vacancy (different role).
    const audit = (await db.collection('sanad_postings').where('roleId', '==', 'acc_audit').get()).docs[0].data();
    assert.equal(audit.employerId, p1.employerId, 'one canonical employer for acme-eg.test');
    assert.notEqual(audit.vacancyId, p1.vacancyId, 'different role → different vacancy');
    console.log('✓ pool: postings stored once; cross-publisher copy merged; oldest date kept; one canonical employer');

    // B9 report, rebuilt from the vacancies.
    const report = await buildSupplyReport(db, NOW);
    assert.ok(report.totalVacancies >= 8, `vacancies counted (${report.totalVacancies})`);
    assert.ok(report.byTrack.accounting.fresh >= 1 && report.byTrack.engineering.vacancies >= 1);
    assert.equal(report.searches.requests, 2);
    assert.ok(report.seats.accounting.freshPerWorkingDay > 0);
    const ambiguousDocs = (await db.collection('sanad_vacancies').where('ambiguousIdentity', '==', true).get()).size;
    assert.equal(report.ambiguous, ambiguousDocs, 'unresolvable vacancies are counted apart, never as supply');
    assert.equal(Object.keys(report.byMetro).some((k) => k === 'non_eg' || k === 'unknown'), false, 'a Riyadh job is not Egyptian supply');
    console.log('✓ report: per track/role/place/seniority, seat estimate, ambiguous kept apart');

    // Re-run the same day: every search is cached — no request, no budget.
    const run2 = await collectSeed({ db, nowMs: NOW + 3_600_000, apiKey: 'k', baseUrl, seed, caps });
    assert.equal(run2.cached, 2);
    assert.equal(run2.requests, 0);
    assert.equal(hits, 2, 'the provider was not called again');
    console.log('✓ cache: the same search is never paid for twice in a Cairo day');

    // Next day: fetched again, but the stored age is NOT re-anchored.
    const before = (await db.doc(`sanad_postings/${acme!.postingIds[0]}`).get()).data()!.earliestMs;
    await collectSeed({ db, nowMs: NOW + 24 * 3_600_000, apiKey: 'k', baseUrl, seed, caps });
    const after = (await db.doc(`sanad_postings/${acme!.postingIds[0]}`).get()).data()!.earliestMs;
    assert.equal(after, before, '«قبل يومين» seen again tomorrow does not make the job younger');
    console.log('✓ ages: the first observation is kept; re-observation never re-anchors');

    // Budget cap: a tiny cap stops the run before the provider is called.
    const hitsBefore = hits;
    const capped = await collectSeed({ db, nowMs: NOW + 48 * 3_600_000, apiKey: 'k', baseUrl, seed, caps: { total: 1, freePool: 0, anchorDay: 1 } });
    assert.ok(capped.budgetDenied, 'denied by the cap');
    assert.ok(hits - hitsBefore <= 1, 'at most the one page the cap allows');
    console.log('✓ budget: the run stops at the cap');

    // Fenced lease: a stale worker can't finish a search another worker took over.
    const k = 'fence-test';
    const a = await claimSearch(db, k, 'A', NOW, 1);
    const b = await claimSearch(db, k, 'B', NOW + 10);
    assert.equal(b.status, 'leased');
    assert.equal(await finishSearch(db, k, a.fence!, { state: 'complete', postingIds: [], requests: 1, nowMs: NOW + 20 }), false);
    assert.equal(await finishSearch(db, k, b.fence!, { state: 'complete', postingIds: [], requests: 1, nowMs: NOW + 20 }), true);
    console.log('✓ lease: an expired worker cannot overwrite the new owner');

    // Employers: a namesake with a different domain is never merged by name.
    const e1 = await resolveEmployer(db, 'nile', ['nile-a.test']);
    const e2 = await resolveEmployer(db, 'nile', ['nile-b.test']);
    assert.notEqual(e1.employerId, e2.employerId);
    assert.equal(e2.ambiguous, true);
    const e3 = await resolveEmployer(db, null, ['nile-a.test']);
    assert.equal(e3.employerId, e1.employerId, 'the domain alone resolves it');
    assert.equal((await resolveEmployer(db, null, [])).employerId, null, 'no name, no domain → unresolved');
    console.log('✓ employers: domain evidence wins; namesakes never merged; unresolved stays unallocatable');
  } finally {
    server.close();
    await deleteApp(app);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
