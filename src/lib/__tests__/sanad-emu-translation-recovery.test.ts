import './sanad-test-guard';
import { syntheticFidelityVerdicts } from './sanad-translation-fidelity-helpers';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { dailyFixture, env, runtime, session } from './sanad-daily-fixtures';
import { cairoAt } from '../sanad/alloc/config';
import { sweepAllocations } from '../sanad/alloc/ledger';
import { ALLOC_COL } from '../sanad/alloc/types';
import { customerDayKey } from '../sanad/alloc/keys';
import { runDigests, type DigestDeps } from '../sanad/daily/digest';
import { runSummaries } from '../sanad/daily/summary';
import type { Digest } from '../sanad/daily/types';
import { ensureMasterTranslation, reviewMasterTranslation, TRANSLATION_PROMPT_VERSION, SANAD_AUTO_TRANSLATION_REVIEWER } from '../sanad/cv/translate';
import { clauseNeedsTranslation } from '../sanad/cv/clause-language';
import { prepareApplication } from '../sanad/cv/application';
import { jobTextHash } from '../sanad/cv/job-brief';
import { validationBrief } from './sanad-cv-validation-helpers';
import type { MasterDoc } from '../sanad/cv/store';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { fakeProvider } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { dispatchSanadOutbox, outboxCairoDay, type DispatchDeps } from '../sanad/gateway/dispatch';
import { recordSanadAck } from '../sanad/gateway/acks';
import { DIGEST_DELAYED_AR } from '../sanad/funnel/copy';

const ymd = '2026-11-23', morning = cairoAt(ymd, '09:00'), recovery = cairoAt(ymd, '09:30');
async function fixture(db: Firestore) {
  const f = await dailyFixture(db, ymd, { realDigests: true });
  f.setClock(morning);
  const c = await f.customer(), offers = [await f.offer(c, false, 'kit'), await f.offer(c, false, 'kit')];
  await f.db.doc(`sanad_alloc_runs/${ymd}`).set({ state: 'complete' });
  const raw = { ...structuredClone(MASTER_CV_FIXTURES[3].golden), name: 'Synthetic Person', headline: 'Accountant',
    summary: ['Reviewed files'], experiences: [], education: [], certifications: [], courses: [], activities: [],
    skills: [], languages: [], projects: [], contact: { email: 'synthetic@example.test', phone: '+20 100 000 0000', location: null, links: [] } };
  const extracted = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'fixture' }, JSON.stringify(raw), true);
  assert(extracted.ok);
  await f.db.doc(`sanad_cv_masters/${c.convId}`).set({ current: extracted.master, subjectId: c.subjectId, translations: {} });
  for (const x of offers) await f.db.doc(`sanad_tailored/${x.a.applicationId}`).update({ status: 'needs_translation', translationLang: 'ar' });
  let nowMs = morning, fixed = false, calls = 0;
  const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => syntheticFidelityVerdicts(req) ?? ({ clauses: JSON.parse(req.user).clauses.map((clause: { clauseId: string; text: string }) =>
    ({ clauseId: clause.clauseId, text: (clause.text === 'Accountant' ? 'محاسب' : 'راجعت الملفات') + (fixed ? '' : ' 99') })) }));
  const alerts: string[] = [];
  const deps: DigestDeps = { ...f.deps, runtime: { ...runtime, dryRun: false }, modelProviders: [provider],
    alertOwner: async (_text, meta) => { alerts.push(meta.ref ?? ''); return { ok: true }; },
    ensureTranslation: async (modelDeps, input) => {
      calls++;
      const result = await ensureMasterTranslation(modelDeps, input);
      if (result.approved) for (const x of offers) await f.db.doc(`sanad_tailored/${x.a.applicationId}`).update({ status: 'ready' });
      return result;
    } };
  const entries = async () => (await f.db.collection('sanad_outbox').where('convId', '==', c.convId).get()).docs;
  let sends = 0;
  const dispatch: DispatchDeps = { ...f.dispatch(morning), now: () => nowMs,
    runtimeFresh: async () => ({ ...runtime, dryRun: false }), claimSlot: async () => ({ allowed: true, reason: 'ok' }),
    send: async (_session, _address, _text, beforeSend) => { assert(await beforeSend()); return `synthetic-recovery-${++sends}`; } };
  return { ...f, c, offers, deps, provider, alerts, entries,
    calls: () => calls, fix: () => { fixed = true; },
    digest: async () => (await offers[0].digestRef.get()).data() as Digest,
    tick: (atMs: number) => { nowMs = atMs; f.setClock(atMs); return runDigests(deps, { nowMs: atMs }); },
    dispatch: async (atMs: number) => { nowMs = atMs; return dispatchSanadOutbox(dispatch, { gatewayConversationId: c.gatewayId }); },
    ack: async (atMs: number) => {
      for (const row of await entries()) {
        const entry = row.data();
        if (entry.status === 'sent') await recordSanadAck({ db: f.db, env }, { session, providerMessageId: entry.providerMessageId, level: 2, atMs });
      }
    },
  };
}
async function scenario(label: string, test: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const projectId = `demo-tr-recovery-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try { await test(await fixture(getFirestore(app))); console.log(`✓ ${label}`); } finally { await deleteApp(app); }
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped translation-recovery emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('failed automatic checks leave the next tick cached and ready items build the digest', async f => {
    const [failing, ready] = [...f.offers].sort((a, b) => a.a.allocId.localeCompare(b.a.allocId));
    const ref = f.db.doc(`sanad_cv_masters/${f.c.convId}`), doc = (await ref.get()).data() as MasterDoc, master = doc.current;
    await ref.update({ status: 'approved', approval: { hash: master.hash, version: master.version, atMs: morning, inboundId: 'synthetic-approval' },
      answers: {}, 'translations.ar': { masterHash: master.hash, promptVersion: TRANSLATION_PROMPT_VERSION,
        clauses: Object.fromEntries(master.clauses.filter(c => clauseNeedsTranslation(c, 'ar')).map(c => [c.id,
          { text: (c.kind === 'headline' ? 'محاسب' : 'راجعت الملفات') + ' 99', checks: ['digits_changed'] }])),
        status: 'pending_review', reviewedBy: SANAD_AUTO_TRANSLATION_REVIEWER, reviewedAtMs: morning - 1, createdAtMs: morning - 2,
        repairAttempts: [{ atMs: morning, provider: 'fake' }] } });
    await f.db.doc('sanad_config/tailor').set({ modelLayer: false });
    await f.db.doc('sanad_config/review').set({ humanReview: false });
    for (const offer of f.offers) await f.db.doc(`sanad_postings/${offer.a.sourcePostingId}`).update({ description: 'Accountant — synthetic vacancy description' });
    let renders = 0, budgetSpent = 0, exhaust = true;
    const realNow = Date.now.bind(Date), dateMock = mock.method(Date, 'now', () => realNow() + budgetSpent);
    const unused = fakeProvider(() => { throw new Error('cooldown must not invoke a model'); });
    const deps: DigestDeps = { ...f.deps, modelProviders: [unused],
      ensureTranslation: ensureMasterTranslation,
      buildBrief: async (_deps, postingId) => ({ ...validationBrief(), postingId, textHash: jobTextHash('Accountant — synthetic vacancy description'),
        language: postingId === failing.a.sourcePostingId ? 'ar' : 'en', title: 'Accountant', employerName: null,
        requestedFields: [], keywords: { skillIds: [], certificateIds: [], roleTerms: [], terms: [] }, roleIds: [], subjectInstruction: null }),
      render: async () => { renders++; return { pdf: Buffer.from(ready.pdf), pages: 1, squeezed: false, overPageLimit: false }; },
      gate: async () => ({ ok: true, pages: 1, problems: [], missing: [], extra: [], minFontPt: 10, warnings: [],
        disagreement: false, engines: { pdfjs: { ok: true, pages: 1, problems: [], missing: [], extra: [], minFontPt: 10, warnings: [] },
          poppler: { ok: true, pages: 1, problems: [], missing: [], extra: [], engine: 'poppler', version: 'fixture' } } }),
      prepare: async (deps, input) => {
        const record = await prepareApplication(deps, input);
        assert.equal(record.status, input.allocId === failing.a.allocId ? 'needs_translation' : 'ready', JSON.stringify(record.reasons));
        if (exhaust && input.allocId === ready.a.allocId) budgetSpent = 45_001;
        return record;
      } };
    try {
      const first = await runDigests(deps, { nowMs: morning });
      assert.equal(first.status, 'partial');
      assert.equal(first.built, 0); assert.equal(renders, 1, 'first tick prepares the ready item before its budget expires');
      assert.equal((await failing.digestRef.get()).exists, false);
      budgetSpent = 0; exhaust = false;
      const reviewed = await ref.get(), readyRef = f.db.doc(`sanad_tailored/${ready.a.applicationId}`), prepared = (await readyRef.get()).data()!;
      assert.equal(reviewed.data()!.translations.ar.reviewedBy, SANAD_AUTO_TRANSLATION_REVIEWER);
      assert(prepared.inputHash);
      const second = await runDigests(deps, { nowMs: morning + 5 * 60_000 });
      assert.equal(second.built, 1); assert.equal(renders, 1, 'the second tick performs no new rendering');
      assert.equal((await readyRef.get()).data()!.inputHash, prepared.inputHash);
      assert.equal((await readyRef.get()).data()!.updatedAtMs, prepared.updatedAtMs, 'ready preparation is reused');
      assert((await ref.get()).updateTime!.isEqual(reviewed.updateTime!), 'the second tick makes no translation review write');
      assert.equal(unused.calls.length, 0);
      const digest = await f.digest(); assert.equal(digest.status, 'built');
      assert.deepEqual(digest.items.map(i => i.allocId), [ready.a.allocId]); assert(digest.awaitingTranslation);
      // Also exercise the review API directly: identical failures are a write-free result.
      const result = await reviewMasterTranslation(f.db, { convId: f.c.convId, lang: 'ar', masterHash: master.hash,
        decision: 'approve', by: SANAD_AUTO_TRANSLATION_REVIEWER, nowMs: morning + 6 * 60_000 }, { providers: [unused] });
      assert(!result.ok && result.error === 'translation_checks_failed');
      assert((await ref.get()).updateTime!.isEqual(reviewed.updateTime!));
    } finally { dateMock.mock.restore(); }
  });
  await scenario('09:00 skip → 09:30 same-id recovery → one list and an evening summary', async f => {
    await f.tick(morning);
    const skipped = await f.digest(), digestId = f.offers[0].digestRef.id;
    assert.equal(skipped.status, 'skipped'); assert.equal(skipped.reason, 'awaiting_translation');
    assert.equal(f.calls(), 1, 'two stalled items cause only one ensure call per customer per tick');
    assert.equal(f.alerts.length, 1);
    assert.equal((await f.entries()).filter(e => e.data().text === DIGEST_DELAYED_AR).length, 1);
    assert.equal((await f.dispatch(morning + 30_000)).sent, 1); await f.ack(morning + 31_000);
    const dailyRef = f.db.doc(`sanad_outbox_daily/${f.c.convId}_${outboxCairoDay(morning)}`);
    assert.equal((await dailyRef.get()).data()?.count, 1, 'delay notice uses one daily proactive turn');
    await f.tick(cairoAt(ymd, '09:10'));
    assert.equal(f.calls(), 2); assert.equal(f.provider.calls.length, 2, '20-minute repair wait prevents model calls');
    f.fix();
    const results = await Promise.all([f.tick(recovery), f.tick(recovery)]);
    assert.equal(results.reduce((sum, result) => sum + result.built, 0), 1, 'the build lease admits one replacement');
    assert.equal(f.provider.calls.length, 4, 'later tick repairs and verifies fidelity without re-requesting the translation');
    const rebuilt = await f.digest();
    assert.equal(rebuilt.status, 'built'); assert.equal(rebuilt.items.length, 2); assert(rebuilt.translationRecovery);
    assert.equal(rebuilt.createdAtMs, skipped.createdAtMs);
    assert.equal((await f.db.collection('sanad_digests').where('convId', '==', f.c.convId).get()).size, 1);
    assert.equal((await f.entries()).filter(e => e.data().digestId === digestId).length, 1);
    assert.equal(f.alerts.length, 1, 'successful recovery never repeats the daily stall alert');
    assert.equal((await f.dispatch(recovery + 30_000)).sent, 1); await f.ack(recovery + 31_000);
    assert.equal((await dailyRef.get()).data()?.count, 1, 'recovered list uses no additional proactive turn');
    for (const x of f.offers) assert((await f.allocation(x.a.allocId)).digestDeliveredAtMs);
    await f.tick(recovery + 10 * 60_000);
    assert.equal((await f.entries()).filter(e => e.data().digestId === digestId).length, 1, 'exactly one list');
    const evening = cairoAt(ymd, '19:00'); f.setClock(evening);
    await runSummaries({ ...f.deps, runtime, extras: async () => ['Synthetic evening summary'] }, { nowMs: evening });
    assert.equal((await f.dispatch(evening + 30_000)).sent, 1, 'evening summary still dispatches after delay + recovered list');
    assert.equal((await dailyRef.get()).data()?.count, 2);
  });
  await scenario('a recovered list is allowed even when the proactive customer counter is already full', async f => {
    await f.tick(morning); await f.dispatch(morning + 30_000); f.fix();
    const dailyRef = f.db.doc(`sanad_outbox_daily/${f.c.convId}_${outboxCairoDay(morning)}`);
    await dailyRef.update({ count: 2 });
    await f.tick(recovery);
    assert.equal((await f.dispatch(recovery + 30_000)).sent, 1);
    assert.equal((await dailyRef.get()).data()?.count, 2, 'recovery neither checks nor increments the customer counter');
  });
  for (const guard of ['cutoff', 'released', 'delivered', 'other_skip', 'lease', 'commit_cutoff', 'commit_subject'] as const) {
    await scenario(`${guard} prevents same-day rebuild`, async f => {
      await f.tick(morning); f.fix();
      const before = await f.digest();
      let atMs = recovery;
      if (guard === 'cutoff') atMs = cairoAt(ymd, '12:00') + 1;
      if (guard === 'released') await f.db.doc(`sanad_allocations/${f.offers[0].a.allocId}`).update({ state: 'released' });
      if (guard === 'delivered') await f.offers[0].digestRef.update({ deliveredAtMs: morning });
      if (guard === 'other_skip') await f.offers[0].digestRef.update({ reason: 'customer_stopped' });
      if (guard === 'lease') await f.db.doc(`sanad_digest_builds/${f.offers[0].digestRef.id}`).set({ token: 'other-builder', untilMs: recovery + 60_000 });
      if (guard === 'commit_cutoff' || guard === 'commit_subject') {
        const original = f.deps.ensureTranslation!;
        f.deps.ensureTranslation = async (...args) => {
          const result = await original(...args);
          if (guard === 'commit_cutoff') await f.db.doc(`sanad_allocations/${f.offers[0].a.allocId}`).update({ ackDeadlineMs: recovery + 30 * 60_000 });
          else await f.c.ref.update({ subjectId: 'synthetic-replaced-subject' });
          return result;
        };
      }
      await f.tick(atMs);
      assert.equal((await f.digest()).status, 'skipped');
      assert.equal((await f.digest()).turnCommittedAtMs, before.turnCommittedAtMs);
      assert.equal((await f.entries()).filter(e => e.data().digestId).length, 0);
      assert.equal(f.calls(), guard.startsWith('commit_') ? 2 : 1, 'no new translation work beyond the cutoff or other guards');
      if (guard === 'cutoff') {
        await sweepAllocations(f.db, { nowMs: cairoAt(ymd, '13:01'), budgetMs: 60_000, limit: 50 });
        for (const x of f.offers) {
          const a = await f.allocation(x.a.allocId);
          assert.equal(a.state, 'released'); assert.equal(a.releaseReason, 'ack_timeout');
        }
        const ledger = await f.db.doc(`${ALLOC_COL.customerDay}/${customerDayKey(f.offers[0].a.scope, f.c.convId, ymd)}`).get();
        assert.equal(ledger.data()?.reservations, 0, 'ack_timeout still refunds the day\'s reservations');
      }
    });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
