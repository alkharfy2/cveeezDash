import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { cairoAt } from '../sanad/alloc/config';
import type { Allocation } from '../sanad/alloc/types';
import { prepareApplication, type TailoredRecord, type ApplicationDeps } from '../sanad/cv/application';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { saveMasterVersion } from '../sanad/cv/store';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { tinyPdf } from './sanad-funnel-fixtures';
import { replyToDigest } from '../sanad/daily/store';
import { summaryIdFor } from '../sanad/daily/summary-store';
import type { Summary } from '../sanad/daily/types';
import { digestReplyAr, summaryTextAr } from '../sanad/funnel/copy';
import { decideReview } from '../sanad/review/decide';
import { REVIEW_ACCESSES, reviewDetail, reviewQueue } from '../sanad/review/queue';
import { runSanadPurge } from '../sanad/funnel/purge';
import { dailyFixture, env } from './sanad-daily-fixtures';

type Fixture = Awaited<ReturnType<typeof dailyFixture>>;
async function scenario(label: string, test: (f: Fixture) => Promise<void>) {
  const projectId = `demo-review-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  // These scenarios exercise K3 human review, which #76 made opt-in.
  try { const f = await dailyFixture(getFirestore(app)); await f.db.doc('sanad_config/review').set({ humanReview: true }); await test(f); console.log(`✓ ${label}`); }
  finally { await deleteApp(app); }
}
/** An offer whose tailored record needs a person (first three), approved by the customer from the digest. */
async function underReview(f: Fixture, channel: 'email' | 'kit' = 'email') {
  const x = await f.offer(undefined, false, channel);
  const ref = f.db.doc(`sanad_tailored/${x.a.applicationId}`);
  await ref.update({ status: 'needs_review', reviewReasons: ['first_three'] });
  const reply = await replyToDigest(f.db, x.convId, { kind: 'numbers', numbers: [1] }, { nowMs: f.start, inboundAtMs: f.start });
  assert(reply.kind === 'result'); assert.deepEqual(reply.approved, []); assert.deepEqual(reply.awaitingReview, [1]);
  assert.equal(((await ref.get()).data() as TailoredRecord).approval, null, "the customer's «1» never clears a review");
  return { ...x, ref };
}
const decide = (f: Fixture, x: { a: Allocation; record: TailoredRecord }, verdict: 'approved' | 'rejected', contentHash = x.record.contentHash) =>
  decideReview(f.db, { applicationId: x.a.applicationId, contentHash, verdict, ...(verdict === 'rejected' ? { reason: 'invented_claim' as const } : {}),
    by: 'reviewer-uid', nowMs: f.start + 60_000 });

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped review emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  process.env.SANAD_FILE_LINK_KEY = env.SANAD_FILE_LINK_KEY; // fixture key: the reviewer detail mints a 5-minute staff link

  await scenario('authorized detail GET writes one metadata-only audit; denied and missing detail disclose nothing', async f => {
    const x = await underReview(f);
    await f.db.doc('sanad_config/review').set({ reviewerUids: ['reviewer-uid'], humanReview: true });
    // Replace only the authentication/service boundary; all detail and audit operations use the emulator.
    const require = createRequire(resolve('package.json'));
    const authPath = require.resolve(resolve('src/lib/api-auth.ts'));
    const adminPath = require.resolve(resolve('src/lib/firebase-admin.ts'));
    require(authPath); require(adminPath);
    const authModule = require.cache[authPath]!, adminModule = require.cache[adminPath]!;
    const originalAuth = authModule.exports, originalAdmin = adminModule.exports;
    let caller: { uid: string; role: string } | null = { uid: 'reviewer-uid', role: 'moderator' };
    authModule.exports = { requireOperator: async () => caller ?? NextResponse.json({ error: 'unauthorized' }, { status: 401 }) };
    adminModule.exports = { getAdminDb: () => f.db };
    const routePath = require.resolve(resolve('src/app/api/sanad/review/route.ts'));
    const originalRoute = require.cache[routePath];
    delete require.cache[routePath];
    try {
      const { GET } = require(routePath) as typeof import('../../app/api/sanad/review/route');
      const get = (id: string) => GET(new NextRequest(`http://localhost/api/sanad/review?id=${encodeURIComponent(id)}`));
      const before = Date.now(), response = await get(x.a.applicationId), after = Date.now();
      assert.equal(response.status, 200);
      assert.equal((await response.json()).contentHash, x.record.contentHash);
      const audits = await f.db.collection(REVIEW_ACCESSES).get();
      assert.equal(audits.size, 1);
      const audit = audits.docs[0].data();
      assert.deepEqual(Object.keys(audit).sort(), ['applicationId', 'atMs', 'by', 'subjectId']);
      assert.deepEqual({ ...audit, atMs: 0 }, { by: 'reviewer-uid', applicationId: x.a.applicationId, subjectId: x.subjectId, atMs: 0 });
      assert(audit.atMs >= before && audit.atMs <= after);
      for (const [id, status, error] of [['missing', 404, 'not_found'], ['bad/id', 400, 'invalid_input']] as const) {
        const denied = await get(id);
        assert.equal(denied.status, status); assert.deepEqual(await denied.json(), { error });
      }
      await x.ref.update({ status: 'blocked' });
      assert.deepEqual(await (await get(x.a.applicationId)).json(), { error: 'not_found' });
      await x.ref.update({ status: 'needs_review' });
      await f.db.doc(`sanad_file_subjects/${x.subjectId}`).set({ revoked: true });
      assert.deepEqual(await (await get(x.a.applicationId)).json(), { error: 'not_found' });
      caller = { uid: 'outsider', role: 'employee' };
      const forbidden = await get(x.a.applicationId);
      assert.equal(forbidden.status, 403); assert.deepEqual(await forbidden.json(), { error: 'forbidden' });
      caller = null;
      const unauthenticated = await get(x.a.applicationId);
      assert.equal(unauthenticated.status, 401); assert.deepEqual(await unauthenticated.json(), { error: 'unauthorized' });
      assert.equal((await f.db.collection(REVIEW_ACCESSES).get()).size, 1);
    } finally {
      authModule.exports = originalAuth; adminModule.exports = originalAdmin;
      delete require.cache[routePath];
      if (originalRoute) require.cache[routePath] = originalRoute;
    }
  });

  for (const [collectionName, counter] of [[REVIEW_ACCESSES, 'reviewAccessesCleaned'], ['sanad_file_access', 'fileAccessesCleaned']] as const) {
    await scenario(`${collectionName} purge keeps 30 days and bounds each run to 1000 rows`, async f => {
      const collection = f.db.collection(collectionName), cutoff = f.start - 30 * 86_400_000;
      for (let start = 0; start < 1001; start += 200) {
        const batch = f.db.batch();
        for (let i = start; i < Math.min(start + 200, 1001); i++) batch.set(collection.doc(`old-${i}`),
          { by: 'reviewer-uid', applicationId: 'application', subjectId: 'subject', atMs: cutoff - 1 });
        await batch.commit();
      }
      await collection.doc('boundary').set({ atMs: cutoff });
      await collection.doc('recent').set({ atMs: f.start });
      const deps = { db: f.db, blobStore: f.blobStore };
      assert.equal((await runSanadPurge(deps, f.start, { deadlineMs: Date.now() - 1 }))[counter], 0);
      assert.equal((await runSanadPurge(deps, f.start))[counter], 1000);
      assert.equal((await collection.get()).size, 3);
      assert.equal((await runSanadPurge(deps, f.start))[counter], 1);
      assert.deepEqual((await collection.get()).docs.map(doc => doc.id).sort(), ['boundary', 'recent']);
    });
  }

  await scenario('PDFG-2 stores only gate codes and preserves reviewer warnings', async f => {
    const x = await f.offer(undefined, false), master = validationMaster();
    assert((await saveMasterVersion(f.db, x.convId, x.subjectId, master,
      { expectedVersion: 0, nowMs: f.start, origin: 'extracted' })).ok);
    await f.db.doc(`sanad_cv_masters/${x.convId}`).update({ status: 'approved',
      approval: { version: master.version, hash: master.hash, atMs: f.start, inboundId: 'approval' } });
    await f.db.doc(`sanad_postings/${x.a.sourcePostingId}`).set(JOB_POST_FIXTURES[3]);
    const gate: NonNullable<ApplicationDeps['gate']> = async () => ({
      ok: true, pages: 1, problems: [], minFontPt: 10, warnings: ['arabic_visual_text_layer'],
      missing: ['synthetic-private-missing'], extra: ['synthetic-private-extra'], disagreement: false,
      engines: {
        pdfjs: { ok: true, pages: 1, problems: [], minFontPt: 10, warnings: ['arabic_visual_text_layer'],
          missing: ['synthetic-private-engine-missing'], extra: ['synthetic-private-engine-extra'] },
        poppler: { ok: true, pages: 1, problems: [], missing: [], extra: [], engine: 'poppler', version: 'synthetic-private-engine' },
      },
    });
    const record = await prepareApplication({ db: f.db, blobStore: f.blobStore, providers: [], clock: () => f.start,
      buildBrief: async () => ({ ...validationBrief(3), requestedFields: [] }),
      render: async () => ({ pdf: Buffer.from(tinyPdf()), pages: 1, squeezed: false, overPageLimit: false }), gate,
    }, { allocId: x.a.allocId, nowMs: f.start });
    assert.equal(record.status, 'needs_review');
    const stored = (await f.db.doc(`sanad_tailored/${x.a.applicationId}`).get()).data() as TailoredRecord;
    const summary = { ok: true, pages: 1, problems: [], minFontPt: 10, warnings: ['arabic_visual_text_layer'] };
    assert.deepEqual(stored.cv?.gate, summary);
    assert(!JSON.stringify(stored).includes('synthetic-private'));
    assert.deepEqual((await reviewDetail(f.db, x.a.applicationId))?.gate, summary);
    // Failed gates retain their diagnostic codes too, without extracted text or engine payloads.
    // Change an input so the successful snapshot is not reused.
    await f.db.doc(`sanad_conversations/${x.convId}`).update({ 'state.onboarding.answers.salaryFloorEgp': 4321 });
    const blocked = await prepareApplication({ db: f.db, blobStore: f.blobStore, providers: [], clock: () => f.start,
      buildBrief: async () => ({ ...validationBrief(3), requestedFields: [] }),
      render: async () => ({ pdf: Buffer.from(tinyPdf()), pages: 1, squeezed: false, overPageLimit: false }),
      gate: async (...args) => ({ ...await gate(...args), ok: false, problems: ['missing_text', 'extra_text'] }),
    }, { allocId: x.a.allocId, nowMs: f.start + 1 });
    assert.equal(blocked.status, 'blocked');
    const blockedStored = (await f.db.doc(`sanad_tailored/${x.a.applicationId}`).get()).data() as TailoredRecord;
    assert.deepEqual(blockedStored.cv?.gate, { ...summary, ok: false, problems: ['missing_text', 'extra_text'] });
    assert(!JSON.stringify(blockedStored).includes('synthetic-private'));
  });

  for (const mixed of [false, true]) await scenario(mixed
    ? 'mixed ready and review selections acknowledge each group and only send the ready item'
    : 'all-review selections acknowledge pending quality review and remain unsendable', async f => {
    const x = await f.offer(undefined, false), y = await f.offer(x, false);
    const pending = mixed ? [y] : [x, y];
    for (const item of pending) await f.db.doc(`sanad_tailored/${item.a.applicationId}`).update({ status: 'needs_review', reviewReasons: ['first_three'] });
    const reply = await replyToDigest(f.db, x.convId, { kind: 'all' }, { nowMs: f.start, inboundAtMs: f.start });
    assert(reply.kind === 'result');
    assert.deepEqual(reply.approved, mixed ? [1] : []);
    assert.deepEqual(reply.awaitingReview, mixed ? [2] : [1, 2]);
    assert.deepEqual(reply.refused, []);
    assert.equal(digestReplyAr(reply), (mixed ? 'تمام ✅ هقدّم على: 1. هبعتلك ملخص الساعة 7 بالليل.\n' : '')
      + `تمام ✅ سجلنا موافقتك على: ${mixed ? '2' : '1، 2'}. فريقنا هيراجع الطلبات دي الأول، واللي يعدّي المراجعة هيتبعت.`);
    await f.run(f.start);
    assert.equal(f.sent.length, mixed ? 1 : 0);
    if (mixed) assert.equal((await f.allocation(x.a.allocId)).state, 'consumed');
    for (const item of pending) {
      const record = (await f.db.doc(`sanad_tailored/${item.a.applicationId}`).get()).data() as TailoredRecord;
      assert.equal(record.status, 'needs_review'); assert.equal(record.approval, null);
      assert.deepEqual(record.reviewReasons, ['first_three']);
      const a = await f.allocation(item.a.allocId);
      assert.equal(a.approvedAtMs, f.start); assert.equal(a.state, 'reserved', 'customer approval cannot send an unreviewed item');
    }
  });

  await scenario('an email under review waits (even approved by the customer) until a reviewer approves the exact bytes', async f => {
    const x = await underReview(f);
    assert.equal((await reviewQueue(f.db, f.start)).items[0]?.applicationId, x.a.applicationId);
    const detail = await reviewDetail(f.db, x.a.applicationId);
    assert.equal(detail?.contentHash, x.record.contentHash); assert(detail?.pdfUrl);
    await f.run(f.start); assert.equal(f.sent.length, 0, 'nothing is sent unreviewed');
    assert.deepEqual(await decide(f, x, 'approved', 'some-other-hash'), { ok: false, error: 'stale' });
    assert.deepEqual(await decide(f, x, 'approved'), { ok: true, status: 'approved' });
    const record = (await x.ref.get()).data() as TailoredRecord;
    assert.equal(record.status, 'ready'); assert.equal(record.approval?.by, 'reviewer'); assert.equal(record.review?.by, 'reviewer-uid');
    assert.equal((await reviewQueue(f.db, f.start)).items.length, 0);
    assert.deepEqual(await decide(f, x, 'approved'), { ok: false, error: 'not_reviewable' });
    await f.run(f.start + 60_000); assert.equal(f.sent.length, 1); assert.equal((await f.allocation(x.a.allocId)).state, 'consumed');
    const log = await f.db.collection('sanad_review_log').get();
    assert.equal(log.size, 1); assert.deepEqual(Object.keys(log.docs[0].data()).sort(),
      ['applicationId', 'atMs', 'by', 'channel', 'contentHash', 'convId', 'reason', 'reviewReasons', 'scope', 'verdict'].sort());
  });

  await scenario('a rejection blocks the record, releases the allocation (idempotent) and the summary says so', async f => {
    const x = await underReview(f);
    assert.deepEqual(await decide(f, x, 'rejected'), { ok: true, status: 'rejected' });
    assert.deepEqual(await decide(f, x, 'rejected'), { ok: true, status: 'rejected' }, 'a retry is harmless');
    const record = (await x.ref.get()).data() as TailoredRecord;
    assert.equal(record.status, 'blocked'); assert(record.reasons.includes('review_rejected')); assert.equal(record.approval, null);
    const a = await f.allocation(x.a.allocId); assert.equal(a.state, 'released'); assert.equal(a.releaseReason, 'review_rejected');
    await f.run(f.start + 60_000); assert.equal(f.sent.length, 0);
    await f.summaries();
    const summary = await f.summary(x.convId);
    assert.equal(summary.rejected, 1); assert.match(summaryTextAr(summary), /شلناها بعد مراجعة الجودة/);
  });

  await scenario('a rejection whose release did not land is finished by the mail queue, never sent', async f => {
    const x = await underReview(f);
    // As if the process died between the record transaction and the release.
    await x.ref.update({ status: 'blocked', reasons: ['review_rejected'], approval: null,
      review: { verdict: 'rejected', by: 'reviewer-uid', atMs: f.start, contentHash: x.record.contentHash, reason: 'invented_claim' } });
    assert.equal((await f.allocation(x.a.allocId)).state, 'reserved');
    const result = await f.run(f.start + 60_000);
    assert.equal(f.sent.length, 0); assert.equal(result.released, 1);
    assert.equal((await f.allocation(x.a.allocId)).releaseReason, 'review_rejected');
  });

  await scenario('a kit still under review at 19:00 keeps its slot one more business day and goes in the next summary', async f => {
    const x = await underReview(f, 'kit');
    await f.summaries();
    const day1 = await f.summary(x.convId);
    assert.equal(day1.kits.length, 0); assert.equal(day1.reviewing, 1); assert.match(summaryTextAr(day1), /لسه بيراجعها فريقنا/);
    const held = await f.allocation(x.a.allocId);
    assert.equal(held.state, 'reserved'); assert.equal(held.kitHeldForYmd, '2026-11-24');
    assert.equal(held.deliverDeadlineMs, Date.parse('2026-11-24T22:00:00Z'), 'start of the day after the next working day (Cairo)');
    assert.deepEqual(await decide(f, x, 'approved'), { ok: true, status: 'approved' });
    await f.summaries(cairoAt('2026-11-24', '19:00'));
    const day2 = (await f.db.doc(`sanad_summaries/${summaryIdFor(x.convId, '2026-11-24')}`).get()).data() as Summary;
    assert.equal(day2.kits.length, 1); assert.equal(day2.kits[0].applicationId, x.a.applicationId);
    assert.equal((await f.allocation(x.a.allocId)).kitHeldForYmd, '2026-11-24', 'held once only');
  });

  await scenario('a kit still under review on its extra day is not held again; a rejection that day is reported', async f => {
    const x = await underReview(f, 'kit');
    await f.summaries();
    const first = await f.allocation(x.a.allocId);
    await f.summaries(cairoAt('2026-11-24', '19:00'));
    const day2 = (await f.db.doc(`sanad_summaries/${summaryIdFor(x.convId, '2026-11-24')}`).get()).data() as Summary;
    assert.equal(day2.kits.length, 0); assert.equal(day2.reviewing, 1);
    const second = await f.allocation(x.a.allocId);
    assert.equal(second.kitHeldForYmd, '2026-11-24'); assert.equal(second.deliverDeadlineMs, first.deliverDeadlineMs, 'never extended twice');
    // Same, but the reviewer rejects it during its extra day: that day's summary says so.
    const y = await underReview(f, 'kit');
    await f.summaries();
    assert.deepEqual(await decide(f, y, 'rejected'), { ok: true, status: 'rejected' });
    await f.db.doc(`sanad_summaries/${summaryIdFor(y.convId, '2026-11-24')}`).delete();
    await f.summaries(cairoAt('2026-11-24', '19:00'));
    const rejectedDay = (await f.db.doc(`sanad_summaries/${summaryIdFor(y.convId, '2026-11-24')}`).get()).data() as Summary;
    assert.equal(rejectedDay.rejected, 1);
  });

  await scenario('approved emails still under review are counted in the summary; a released record is not reviewable', async f => {
    const x = await underReview(f);
    await f.summaries();
    assert.equal((await f.summary(x.convId)).reviewing, 1);
    await f.db.doc(`sanad_allocations/${x.a.allocId}`).update({ state: 'released', releaseReason: 'admin' });
    assert.deepEqual(await decide(f, x, 'approved'), { ok: false, error: 'not_reviewable' });
    assert.equal((await reviewQueue(f.db, f.start)).items.length, 0, 'released work leaves the queue');
  });
}
main().catch(error => { console.error(error); console.error('Review emulator suite failed'); process.exitCode = 1; });
