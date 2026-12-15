import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { cairoAt, DEFAULT_ALLOC_CONFIG } from '../sanad/alloc/config';
import { reserveAllocation } from '../sanad/alloc/ledger';
import { customerDayKey, scopedKey } from '../sanad/alloc/keys';
import type { Allocation } from '../sanad/alloc/types';
import { applicationContentHash, type TailoredRecord } from '../sanad/cv/application';
import { readSanadRuntimeFresh } from '../sanad/config';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { runSendQueue, SEND_SCAN_CAP, SEND_SCAN_STATE_ID, sendGapMs, type SendQueueDeps, type SendState } from '../sanad/daily/send';
import { dryMailSender, mailHash, type SanadMailMessage, type SanadMailSender, type SanadSendOutcome } from '../sanad/daily/sender';
import { digestIdFor, digestItem, replyToDigest } from '../sanad/daily/store';
import type { Digest } from '../sanad/daily/types';
import { ensureConversation } from '../sanad/funnel/store';
import { initialFunnelState } from '../sanad/funnel/engine';
import { emptySubscription } from '../sanad/plans/subscription';
import type { Subscription } from '../sanad/plans/types';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { storeFile } from '../sanad/storage/files';
import type { MxDeps } from '../sanad/jobs/verify';

const ymd = '2026-11-23', start = cairoAt(ymd, '10:00'), DAY = 86_400_000;
const env = { NODE_ENV: 'test', SANAD_ENABLED: 'true' };
async function fixture(db: Firestore) {
  let serial = 0, nowMs = start;
  const id = () => `synthetic-${++serial}`;
  const blobStore = memoryBlobStore(), sent: { convId: string; message: SanadMailMessage }[] = [], prepared: string[] = [];
  let outcome: SanadSendOutcome = { result: 'sent', providerRef: 'fake-provider' };
  const sender: SanadMailSender = { kind: 'gmail', async send(convId, message, authorise) { if (!await authorise()) return { result: 'aborted', code: 'fake_authorisation_refused' }; sent.push({ convId, message }); return outcome; } };
  const mx: MxDeps & Required<Pick<MxDeps, 'resolveMx'>> = {
    resolveMx: async () => [{ exchange: 'fake-mx.example.test', priority: 10 }], now: () => new Date(nowMs), timeoutMs: 5,
  };
  const deps: SendQueueDeps = { db, env, blobStore, clock: () => nowMs,
    runtimeFresh: async () => ({ ...await readSanadRuntimeFresh(env, db), dryRun: false }),
    prepare: async (_deps, { allocId }) => {
      prepared.push(allocId);
      const a = (await db.doc(`sanad_allocations/${allocId}`).get()).data() as Allocation;
      return (await db.doc(`sanad_tailored/${a.applicationId}`).get()).data() as TailoredRecord;
    },
  };
  await db.doc('sanad_config/daily').set({ ...DEFAULT_DAILY_CONFIG, enabled: true, sendEnabled: true });
  await db.doc('sanad_config/alloc').set({ ...DEFAULT_ALLOC_CONFIG, enabled: true, perCustomerDayReservations: 10 });
  async function customer() {
    const convId = 'sim_' + id(), c = await ensureConversation(db, { convId, transport: 'sim', numberHash: id(), nowMs, synthetic: true });
    const sub: Subscription = { ...emptySubscription({ convId, transport: 'sim', gatewayConversationId: null, session: null, sim: null, test: false }, nowMs),
      status: 'active', track: 'engineering', startedAtMs: nowMs - DAY, endsAtMs: nowMs + 100 * DAY,
      periods: [{ activationId: id(), planId: null, priceEgp: null, startMs: nowMs - DAY, endMs: nowMs + 100 * DAY,
        kind: 'new', by: 'test', guarantee: { type: 'email_sends', target: 30, count: 0, approvedSends: 0, interviewReported: false } }] };
    await db.doc(`sanad_subscriptions/${convId}`).set(sub);
    await db.doc(`sanad_conversations/${convId}`).update({ state: { ...initialFunnelState({ nowMs, synthetic: true }),
      owner: 'sanad', stage: 'active', profileConfirmedAtMs: nowMs,
      consent: { version: 'test', atMs: nowMs, inboundId: id(), reply: '1' }, paid: { activationId: id(), by: 'staff', atMs: nowMs },
      master: { status: 'approved', hash: 'synthetic-master', version: 1, failures: 0, editRounds: 0 },
      profile: { track: 'engineering', roleIds: ['eng_civil'], years: 4, cityText: 'القاهرة', governorate: 'cairo', metro: 'greater_cairo',
        gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], skills: ['autocad'],
        currentEmployer: null, summaryAr: 'عميل تجريبي', facts: [] },
      applyConsent: { decision: 'granted', version: 'test', atMs: nowMs, inboundId: id(), reply: '1' },
    } });
    await db.doc('sanad_oauth_tokens/' + convId).set({ status: 'connected', subjectId: c.subjectId });
    return { convId, subjectId: c.subjectId };
  }
  async function offer(existing?: Awaited<ReturnType<typeof customer>>, approved = true) {
    const c = existing ?? await customer();
    const vacancyId = id(), sourcePostingId = id(), employerId = id();
    const member = { disposition: 'email_auto', channel: 'email' };
    await db.doc(`sanad_employers/${employerId}`).set({ provisional: false });
    await db.doc(`sanad_vacancies/${vacancyId}`).set({ employerId, roleId: 'eng_civil', track: 'engineering', eligible: true,
      earliestMs: nowMs, governorate: 'cairo', metro: 'greater_cairo', seniority: 'mid_3_5', skills: ['autocad'],
      employerNameKeys: ['synthetic employer'], requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false,
        nationalities: null, minYears: 1, maxYears: 5, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] },
      eligibleEmail: true, eligibleKit: false, ambiguousIdentity: false, confidential: false, members: { [sourcePostingId]: member } });
    await db.doc(`sanad_postings/${sourcePostingId}`).set({ ...member, vacancyId, applyEmail: `hr@${employerId}.test`,
      updatedAtMs: nowMs, title: 'Synthetic role', employerName: 'Synthetic employer', city: 'Cairo' });
    const r = await reserveAllocation(db, { ...c, vacancyId, sourcePostingId, channel: 'email', score: 90, tieBreak: c.convId,
      policyVersion: 'test', runId: 'test', nowMs });
    assert(r.status === 'reserved');
    const a = (await db.doc(`sanad_allocations/${r.allocId}`).get()).data() as Allocation;
    const pdf = new TextEncoder().encode(`%PDF-synthetic-${a.applicationId}`);
    const file = await storeFile({ db, store: blobStore }, { kind: 'pdf', subjectKey: c.subjectId, bytes: pdf, contentType: 'application/pdf' });
    assert(file.fileId && !file.error);
    const record: TailoredRecord = { applicationId: a.applicationId, allocId: a.allocId, allocVersion: a.version, convId: c.convId, subjectId: c.subjectId,
      scope: 'live', channel: 'email', postingId: sourcePostingId, vacancyId, status: 'ready', contentHash: '', approval: null,
      masterVersion: 1, masterHash: 'synthetic-master', briefTextHash: 'synthetic-brief', selectionHash: 'synthetic-selection',
      validation: { validatorVersion: 'fake', ok: true, violations: [], atMs: nowMs }, coverage: { before: null, after: null },
      reasons: [], needsAnswer: [], reviewReasons: [], inputHash: 'synthetic-input', createdAtMs: nowMs, updatedAtMs: nowMs,
      email: { subject: { text: 'Synthetic exact subject', segments: [] }, body: { text: 'Synthetic exact body', segments: [] }, words: 3 }, kit: null,
      cv: { fileId: file.fileId, sha256: mailHash(pdf), pages: 1, lang: 'en', gate: { ok: true } as NonNullable<TailoredRecord['cv']>['gate'] },
    };
    record.contentHash = applicationContentHash(record);
    await db.doc(`sanad_tailored/${a.applicationId}`).set(record);
    const digestRef = db.doc(`sanad_digests/${digestIdFor(c.convId, ymd)}`);
    const prior = (await digestRef.get()).data() as Digest | undefined;
    const items = [...(prior?.items ?? []), digestItem(a, { title: 'Synthetic role' }, (prior?.items.length ?? 0) + 1, false, record.contentHash)];
    await digestRef.set({ convId: c.convId, ymd, subjectId: c.subjectId, createdAtMs: start - 1000,
      turnCommittedAtMs: start - 500, messageRef: 'synthetic-dispatched-digest', status: 'built', items });
    if (approved) {
      const reply = await replyToDigest(db, c.convId, { kind: 'numbers', numbers: [items.length] }, { nowMs, inboundAtMs: nowMs });
      assert(reply.kind === 'result'); assert.deepEqual(reply.approved, [items.length]);
    }
    return { ...c, a, record, digestRef, pdf };
  }
  return { db, deps, blobStore, sender, mx, sent, prepared, customer, offer,
    setOutcome: (value: SanadSendOutcome) => { outcome = value; },
    run: (atMs = nowMs, options: Partial<Parameters<typeof runSendQueue>[1]> = {}) => {
      nowMs = atMs; return runSendQueue(deps, { nowMs, sender, mx, elapsedNowMs: () => 0, ...options });
    },
    allocation: async (allocId: string) => (await db.doc(`sanad_allocations/${allocId}`).get()).data() as Allocation,
    sendState: async (convId: string) => (await db.doc(`sanad_send_state/${convId}`).get()).data() as SendState,
  };
}
async function scenario(label: string, test: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const projectId = `demo-send-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try { await test(await fixture(getFirestore(app))); console.log(`✓ ${label}`); }
  finally { await deleteApp(app); }
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped daily send emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('elapsed budget exhaustion reports partial sends and the next run finishes with frozen business time', async f => {
    const first = await f.offer(), second = await f.offer();
    await f.db.doc(`sanad_allocations/${first.a.allocId}`).update({ approvedAtMs: start - 1 });
    let elapsed = 0;
    const sender: SanadMailSender = { kind: 'gmail', async send(...args) {
      const outcome = await f.sender.send(...args);
      elapsed = 1001;
      return outcome;
    } };
    const partial = await f.run(start, { sender, budgetMs: 1000, elapsedNowMs: () => elapsed });
    assert.equal(partial.status, 'partial'); assert.equal(partial.budgetExhausted, true);
    assert.equal(partial.sent, 1); assert.equal(partial.candidates, 1);
    assert.equal((await f.allocation(first.a.allocId)).state, 'consumed');
    assert.equal((await f.allocation(second.a.allocId)).state, 'reserved');
    const finished = await f.run();
    assert.equal(finished.status, 'complete'); assert.equal(finished.budgetExhausted, false);
    assert.equal(finished.sent, 1); assert.equal(f.sent.length, 2);
    assert.equal((await f.allocation(second.a.allocId)).state, 'consumed');
    for (const x of [first, second]) assert.equal((await f.sendState(x.convId)).lastAttemptAtMs, start);
  });
  await scenario('approved content is sent once; ledger and guarantee consumed, message uses the prepared record', async f => {
    const x = await f.offer();
    assert.equal((await f.db.doc(`sanad_tailored/${x.a.applicationId}`).get()).data()?.approval.contentHash, x.record.contentHash);
    assert.equal((await f.run()).sent, 1); await f.run(start + 30 * 60_000);
    assert.equal(f.sent.length, 1); assert.equal((await f.allocation(x.a.allocId)).state, 'consumed');
    const { bytes, ...attachment } = f.sent[0].message.attachment;
    assert.deepEqual({ ...f.sent[0].message, attachment }, { applicationId: x.a.applicationId, to: x.a.applyInbox, subject: x.record.email!.subject.text,
      body: x.record.email!.body.text, scope: 'live', attachment: { fileId: x.record.cv!.fileId, fileName: 'CV.pdf', sha256: x.record.cv!.sha256 } });
    assert(bytes && mailHash(bytes) === x.record.cv!.sha256, 'the exact stored PDF bytes reach the sender');
    const day = (await f.db.doc(`sanad_alloc_customer_day/${customerDayKey('live', x.convId, ymd)}`).get()).data();
    assert.equal(day?.sends, 1);
    const sub = (await f.db.doc(`sanad_subscriptions/${x.convId}`).get()).data(); assert.equal(sub?.periods[0].guarantee.count, 1);
  });
  await scenario('09:00 inclusive, 17:00 exclusive; Friday and holidays do no preparation or sending', async f => {
    await f.offer();
    for (const at of [cairoAt(ymd, '08:59'), cairoAt(ymd, '17:00'), cairoAt(ymd, '17:01'), cairoAt('2026-11-27', '10:00')]) {
      assert.equal((await f.run(at)).status, 'outside_hours');
    }
    assert.equal((await f.run(start, { holidays: new Set([ymd]) })).status, 'outside_hours');
    assert.equal(f.prepared.length, 0); assert.equal(f.sent.length, 0);
    assert.equal((await f.run(cairoAt(ymd, '09:00'))).sent, 1);
  });
  await scenario('per-customer gap is stable across retries, other customers continue, overlapping runs serialize', async f => {
    const c = await f.customer(), first = await f.offer(c), second = await f.offer(c), other = await f.offer();
    await f.db.doc(`sanad_allocations/${first.a.allocId}`).update({ approvedAtMs: start - 2 });
    await f.db.doc(`sanad_allocations/${second.a.allocId}`).update({ approvedAtMs: start - 1 });
    await Promise.all([f.run(), f.run()]);
    assert.equal(f.sent.filter(s => s.convId === c.convId).length, 1); assert.equal(f.sent.filter(s => s.convId === other.convId).length, 1);
    assert.equal((await f.allocation(first.a.allocId)).state, 'consumed');
    const gap = sendGapMs(c.convId, 1, DEFAULT_DAILY_CONFIG);
    await f.run(start + gap - 1); await f.run(start + gap - 1); assert.equal(f.sent.length, 2);
    await f.run(start + gap); assert.equal(f.sent.length, 3); assert.equal((await f.allocation(second.a.allocId)).state, 'consumed');
  });
  await scenario('the independent day guard caps even dry attempts at five and resets on the next Cairo day', async f => {
    const c = await f.customer(); for (let n = 0; n < 6; n++) await f.offer(c);
    for (let n = 0; n < 6; n++) await f.run(start + n * 30 * 60_000, { sender: dryMailSender(f.db, () => start + n * 30 * 60_000) });
    assert.equal((await f.db.collection('sanad_dry_sends').get()).size, 5); assert.equal((await f.sendState(c.convId)).attemptsToday, 5);
    await f.run(cairoAt('2026-11-24', '10:00'), { sender: dryMailSender(f.db) });
    assert.equal((await f.db.collection('sanad_dry_sends').get()).size, 6); assert.equal((await f.sendState(c.convId)).attemptsToday, 1);
  });
  await scenario('content changed after digest approval releases without sending', async f => {
    const x = await f.offer();
    const record = { ...x.record, email: { ...x.record.email!, subject: { ...x.record.email!.subject, text: 'Changed synthetic subject' } } };
    record.contentHash = applicationContentHash(record);
    await f.db.doc(`sanad_tailored/${x.a.applicationId}`).set(record);
    assert.equal((await f.run()).released, 1); assert.equal(f.sent.length, 0);
    const a = await f.allocation(x.a.allocId); assert.equal(a.state, 'released'); assert.equal(a.needsReview, false);
    assert.equal(a.releaseReason, 'content_changed');
  });
  await scenario('needs_review, missing/mismatched approval and a legacy digest without a hash never send', async f => {
    for (const kind of ['needs_review', 'missing', 'mismatch', 'legacy'] as const) {
      const x = await f.offer(), ref = f.db.doc(`sanad_tailored/${x.a.applicationId}`);
      if (kind === 'legacy') { const d = (await x.digestRef.get()).data() as Digest; d.items[0].contentHash = ''; await x.digestRef.set(d); }
      else await ref.update(kind === 'needs_review' ? { status: 'needs_review' } : { approval: kind === 'missing' ? null : { contentHash: 'other', atMs: start, by: 'customer' } });
    }
    await f.run(); assert.equal(f.sent.length, 0);
  });
  await scenario('suppression and definite MX failures release the reservation; resolver sees only a domain', async f => {
    for (const kind of ['suppressed', 'no_mx', 'null_mx', 'nxdomain'] as const) {
      const x = await f.offer();
      if (kind === 'suppressed') await f.db.doc(`sanad_suppressed_inboxes/${x.a.inboxKey}`).set({ atMs: start, status: 'confirmed' });
      const resolveMx: NonNullable<MxDeps['resolveMx']> = async domain => {
        assert.equal(domain, x.a.applyInbox!.split('@')[1]); assert(!domain.includes('@'));
        if (kind === 'nxdomain') throw Object.assign(new Error('synthetic'), { code: 'ENOTFOUND' });
        return kind === 'suppressed' ? [{ exchange: 'fake-mx.example.test', priority: 10 }]
          : kind === 'null_mx' ? [{ exchange: '.', priority: 0 }] : [];
      };
      await f.run(start, { mx: { resolveMx } });
      const a = await f.allocation(x.a.allocId); assert.equal(a.state, 'released'); assert.equal(a.releaseReason, 'vacancy_changed');
    }
    assert.equal(f.sent.length, 0);
  });
  await scenario('MX timeout/error keeps the item and does not advance attempts; next tick retries', async f => {
    const x = await f.offer();
    await f.run(start, { mx: { resolveMx: async () => new Promise(() => {}), timeoutMs: 1 } });
    assert.equal((await f.allocation(x.a.allocId)).state, 'reserved'); assert.equal((await f.sendState(x.convId)).attempts, 0);
    await f.run(start, { mx: { resolveMx: async () => { throw new Error('synthetic error'); } } });
    assert.equal((await f.allocation(x.a.allocId)).state, 'reserved');
    assert.equal((await f.run()).sent, 1);
  });
  await scenario('ambiguous acceptance and sender exceptions are held and never resent', async f => {
    for (const throws of [false, true]) {
      const x = await f.offer();
      f.setOutcome({ result: 'ambiguous', code: 'fake-timeout' });
      const sender: SanadMailSender = throws ? { kind: 'gmail', send: async () => { throw new Error('synthetic unknown acceptance'); } } : f.sender;
      assert.equal((await f.run(start, { sender })).needsReview, 1);
      const a = await f.allocation(x.a.allocId); assert.equal(a.needsReview, true); assert.equal(a.state, 'authorised');
      const calls = f.sent.length; await f.run(start + 30 * 60_000); assert.equal(f.sent.length, calls);
    }
  });
  await scenario('definite sender failure releases, while recording an attempt', async f => {
    const x = await f.offer(); f.setOutcome({ result: 'failed_definite', code: 'fake-rejected' });
    assert.equal((await f.run()).failed, 1); assert.equal((await f.allocation(x.a.allocId)).releaseReason, 'send_failed');
    assert.equal((await f.sendState(x.convId)).attempts, 1);
  });
  await scenario('daily and runtime kill switches flipped after preparation, including after authorization, block send', async f => {
    const offered: string[] = [];
    for (const kind of ['daily', 'runtime', 'final'] as const) {
      await f.db.doc('sanad_config/daily').update({ sendEnabled: true }); await f.db.doc('sanad_config/runtime').set({ killed: false });
      const x = await f.offer(), prepare = f.deps.prepare!, runtime = f.deps.runtimeFresh!; offered.push(x.a.allocId);
      if (kind === 'final') {
        let calls = 0;
        // Call 1 = tick start, 2 = check before authorising, 3 = final check after authorising.
        f.deps.runtimeFresh = async () => { if (++calls === 3) await f.db.doc('sanad_config/runtime').set({ killed: true }); return runtime(); };
      } else f.deps.prepare = async (...args) => {
        const result = await prepare(...args);
        await f.db.doc(kind === 'daily' ? 'sanad_config/daily' : 'sanad_config/runtime').update(kind === 'daily' ? { sendEnabled: false } : { killed: true });
        return result;
      };
      await f.run(); assert.equal(f.sent.length, 0); assert.notEqual((await f.allocation(x.a.allocId)).state, 'consumed');
      // Temporary holds after authorisation preserve approved reservations.
      if (kind === 'final') {
        const states = await Promise.all(offered.map(id => f.allocation(id)));
        assert(states.every(s => s.state !== 'authorised' && s.state !== 'consumed'));
        assert(states.every(s => s.state === 'reserved' && s.approvedAtMs !== null));
      }
      f.deps.prepare = prepare; f.deps.runtimeFresh = runtime;
    }
  });
  await scenario('STOP after preparation reaches authoriseSend, which releases instead of sending', async f => {
    const x = await f.offer();
    await f.run(start, { mx: { resolveMx: async () => {
      await f.db.doc(`sanad_conversations/${x.convId}`).update({ 'state.stoppedAtMs': start, 'state.stage': 'stopped' });
      return [{ exchange: 'fake-mx.example.test', priority: 10 }];
    } } });
    assert.equal(f.sent.length, 0); assert.equal((await f.allocation(x.a.allocId)).state, 'released');
    assert.equal((await f.allocation(x.a.allocId)).releaseReason, 'declined');
  });
  await scenario('dry path changes only record metadata, skips repeat point reads, and still allows live sending', async f => {
    const x = await f.offer();
    const paths = [`sanad_allocations/${x.a.allocId}`, `sanad_alloc_vacancy/${scopedKey('live', x.a.vacancyId)}`,
      `sanad_alloc_employer/${scopedKey('live', x.a.employerId)}`, `sanad_alloc_inbox/${scopedKey('live', x.a.inboxKey!)}`,
      `sanad_alloc_customer_day/${customerDayKey('live', x.convId, ymd)}`, `sanad_subscriptions/${x.convId}`];
    const before = await Promise.all(paths.map(async path => (await f.db.doc(path).get()).data()));
    assert.equal((await f.run(start, { sender: dryMailSender(f.db, () => start) })).dryRun, 1);
    before[0] = { ...before[0], dryRecordedApplicationId: x.a.applicationId };
    assert.deepEqual(await Promise.all(paths.map(async path => (await f.db.doc(path).get()).data())), before);
    assert.equal(f.sent.length, 0); assert.equal((await f.sendState(x.convId)).attempts, 1);
    const stored = (await f.db.doc(`sanad_dry_sends/${x.a.applicationId}`).get()).data()!;
    assert.deepEqual(Object.keys(stored).sort(), ['applicationId', 'convId', 'toDomain', 'subjectHash', 'bodyHash', 'attachmentSha256', 'atMs'].sort());
    assert(!JSON.stringify(stored).includes(x.a.applyInbox!));
    const pointReads: string[] = [];
    f.deps.db = new Proxy(f.db, { get(target, key) {
      if (key === 'collection') return (path: string) => {
        const collection = target.collection(path);
        if (!['sanad_customer_kills', 'sanad_dry_sends'].includes(path)) return collection;
        return new Proxy(collection, { get(col, method) {
          if (method === 'doc') return (id: string) => {
            const ref = col.doc(id);
            return new Proxy(ref, { get(doc, member) {
              if (member === 'get') return () => { pointReads.push(doc.path); return doc.get(); };
              const value = Reflect.get(doc, member);
              return typeof value === 'function' ? value.bind(doc) : value;
            } });
          };
          const value = Reflect.get(col, method);
          return typeof value === 'function' ? value.bind(col) : value;
        } });
      };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    for (const minutes of [30, 60]) await f.run(start + minutes * 60_000, { sender: dryMailSender(f.db) });
    assert.deepEqual(pointReads, [], 'metadata skips both the kill lookup and dry-record lookup');
    assert.equal((await f.sendState(x.convId)).attempts, 1);
    assert.deepEqual(await Promise.all(paths.map(async path => (await f.db.doc(path).get()).data())), before);
    assert.equal((await f.run(start + 3 * 3_600_000)).sent, 1, 'live sending ignores dry metadata');
    assert.equal((await f.allocation(x.a.allocId)).state, 'consumed');
    assert.equal(f.sent.length, 1);
  });
  await scenario('production stays dry unless every real-send switch is set; revoked subjects and corrupt PDF bytes block even dry sends', async f => {
    // Phase C: the real runtime (not the fixture's forced dryRun:false) decides. Production with SANAD_ENABLED but
    // without SANAD_DRY_RUN=false and sanad_config/runtime {dryRun:false} records a dry send, never calls the sender.
    const x = await f.offer(), fixtureRuntime = f.deps.runtimeFresh!, prodEnv = { ...env, NODE_ENV: 'production' };
    f.deps.runtimeFresh = () => readSanadRuntimeFresh(prodEnv, f.db);
    assert.equal((await f.run()).dryRun, 1); assert.equal(f.sent.length, 0); assert.equal((await f.allocation(x.a.allocId)).state, 'reserved');
    f.deps.runtimeFresh = fixtureRuntime;
    const revoked = await f.offer(); await f.db.doc(`sanad_file_subjects/${revoked.subjectId}`).set({ revoked: true });
    const corrupt = await f.offer();
    const file = (await f.db.doc(`sanad_files/${corrupt.record.cv!.fileId}`).get()).data()!;
    f.blobStore.contents.set(file.objectKey, { bytes: new Uint8Array([1, 2, 3]), contentType: 'application/pdf' });
    await f.run(start + 30 * 60_000, { sender: dryMailSender(f.db) });
    assert.equal((await f.db.collection('sanad_dry_sends').get()).size, 1);
  });
  await scenario('master switches, test scope, maxPerRun and approval ordering are enforced', async f => {
    const first = await f.offer(), second = await f.offer(); await f.offer(undefined, false);
    await f.db.doc(`sanad_allocations/${first.a.allocId}`).update({ approvedAtMs: start - 2 });
    await f.db.doc(`sanad_allocations/${second.a.allocId}`).update({ approvedAtMs: start - 1 });
    await f.db.doc('sanad_config/daily').update({ sendEnabled: false });
    assert.equal((await f.run()).status, 'send_disabled'); assert.equal(f.prepared.length, 0);
    await f.db.doc('sanad_config/daily').update({ sendEnabled: true, enabled: false }); assert.equal((await f.run()).status, 'send_disabled');
    await f.db.doc('sanad_config/daily').update({ enabled: true, maxPerRun: 1 });
    assert.equal((await f.run()).candidates, 1); assert.equal(f.sent[0].message.applicationId, first.a.applicationId);
    await f.db.doc('sanad_config/daily').update({ testScope: false });
    await f.db.doc(`sanad_allocations/${second.a.allocId}`).update({ scope: 'test' });
    await f.run(); assert.equal(f.sent.length, 1);
  });
  await scenario('older approved rows that cannot be worked on never starve a later sendable item', async f => {
    const x = await f.offer(), base = await f.allocation(x.a.allocId), batch = f.db.batch();
    // 130 > one 100-row page: the queue must page past them instead of re-reading the same stuck head every tick.
    for (let i = 0; i < 130; i++) batch.set(f.db.doc(`sanad_allocations/synthetic-held-${i}`), { ...base,
      allocId: `synthetic-held-${i}`, applicationId: `synthetic-held-${i}_v1`, needsReview: true, approvedAtMs: start - 10_000 - i });
    await batch.commit();
    const result = await f.run();
    assert.equal(f.sent.length, 1); assert.equal(f.sent[0].message.applicationId, x.a.applicationId); assert(result.candidates > 100);
  });
  await scenario('persistent scan cursor reaches a sendable item beyond four hundred blockers and wraps', async f => {
    const x = await f.offer(), base = await f.allocation(x.a.allocId), batch = f.db.batch();
    // Equal timestamps also exercise the document-id tie breaker across ticks.
    for (let i = 0; i < SEND_SCAN_CAP + 25; i++) batch.set(f.db.doc(`sanad_allocations/held-${i}`), {
      ...base, allocId: `held-${i}`, applicationId: `held-${i}_v1`, needsReview: true, approvedAtMs: start - 1,
    });
    await batch.commit();
    const first = await f.run();
    assert.equal(first.candidates, SEND_SCAN_CAP); assert.equal(f.sent.length, 0);
    const scan = f.db.doc(`sanad_send_state/${SEND_SCAN_STATE_ID}`);
    assert((await scan.get()).data()?.cursor);
    const second = await f.run();
    assert(second.candidates <= SEND_SCAN_CAP); assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].message.applicationId, x.a.applicationId);
    assert.equal((await scan.get()).data()?.cursor, null);
    assert.equal((await f.run()).candidates, SEND_SCAN_CAP, 'the next tick wraps to the held head');
  });
  await scenario('late daily switch holds preserve approval and restore counters before resuming', async f => {
    const x = await f.offer();
    const sender: SanadMailSender = { kind: 'gmail', async send(convId, message, authorise) {
      await f.db.doc('sanad_config/daily').update({ sendEnabled: false });
      return f.sender.send(convId, message, authorise);
    } };
    await f.run(start, { sender });
    const held = await f.allocation(x.a.allocId);
    assert.equal(held.state, 'reserved'); assert(held.approvedAtMs !== null);
    assert.equal((await f.sendState(x.convId)).attemptsToday, 0);
    assert.equal((await f.db.doc(`sanad_alloc_customer_day/${customerDayKey('live', x.convId, ymd)}`).get()).data()?.sends, 0);
    assert.deepEqual((await f.db.doc(`sanad_alloc_inbox/${scopedKey('live', x.a.inboxKey!)}`).get()).data()?.sends, []);
    await f.db.doc('sanad_config/daily').update({ sendEnabled: true });
    assert.equal((await f.run()).sent, 1);
  });
}
main().catch((error) => { console.error(error); console.error('Daily send emulator suite failed'); process.exitCode = 1; });
