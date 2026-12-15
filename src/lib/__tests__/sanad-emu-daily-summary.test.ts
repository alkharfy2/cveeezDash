import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { cairoAt, DEFAULT_ALLOC_CONFIG } from '../sanad/alloc/config';
import { reserveAllocation, deliverKit, releaseAllocation } from '../sanad/alloc/ledger';
import { customerDayKey, scopedKey, suppressionApplies } from '../sanad/alloc/keys';
import type { Allocation } from '../sanad/alloc/types';
import { applicationContentHash, type TailoredRecord } from '../sanad/cv/application';
import { readSanadRuntimeFresh } from '../sanad/config';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { runSendQueue, sendGapMs, type SendQueueDeps, type SendState } from '../sanad/daily/send';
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

import { summaryTextAr } from '../sanad/funnel/copy';
import { runSummaries } from '../sanad/daily/summary';
import { summaryIdFor } from '../sanad/daily/summary-store';
import type { Summary } from '../sanad/daily/types';
import { runFunnelTurn } from '../sanad/funnel/runner';
import { conversationIdFor, numberHashFor } from '../sanad/funnel/ids';
import { dispatchSanadOutbox, outboxCairoDay, type DispatchDeps } from '../sanad/gateway/dispatch';
import { recordSanadAck } from '../sanad/gateway/acks';
import { gatewayInboundId, gatewayMessageRef } from '../sanad/gateway/ids';
import { recordSummaryDelivery, applyKitDelivery, retryKitDeliveries } from '../sanad/daily/summary-delivery';
import { decideInboxSuppression, releaseSuppressedInbox, reportBounce } from '../sanad/daily/bounce';
import { replyToDaily } from '../sanad/daily/replies';
import { purgeConversation } from '../sanad/funnel/purge';
import * as copy from '../sanad/funnel/copy';
import { AUTOPILOT_ON } from '../sanad/daily/autopilot-policy';

import { dailyFixture as fixture, DAY, session, env, runtime } from './sanad-daily-fixtures';

async function scenario(label: string, test: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>, ymd?: string) {
  const projectId = `demo-summary-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try { await test(await fixture(getFirestore(app), ymd)); console.log(`✓ ${label}`); }
  finally { await deleteApp(app); }
}
async function ackEntry(f: Awaited<ReturnType<typeof fixture>>, entryId: string, atMs = f.evening + 30_000) {
  const providerMessageId = `synthetic-ack-${entryId}`;
  await f.db.doc(`sanad_outbox_acks/${gatewayInboundId(session, providerMessageId, env)}`).set({
    entryId, session, level: 0, levelAtMs: atMs - 1, history: [],
  });
  await recordSanadAck({ db: f.db, env }, { session, providerMessageId, level: 2, atMs });
  return providerMessageId;
}
async function dispatchKitMessages(f: Awaited<ReturnType<typeof fixture>>, c: { convId: string; gatewayId: string }) {
  let serial = 0;
  const fakeSend = async (_session: string, _address: string, _payload: unknown, beforeSend: () => Promise<boolean>) => {
    assert(await beforeSend()); return `synthetic-quoted-kit-${++serial}`;
  };
  const deps: DispatchDeps = { ...f.dispatch(), blobStore: f.blobStore, runtimeFresh: async () => ({ ...runtime, dryRun: false }),
    claimSlot: async () => ({ allowed: true, reason: 'ok' }), send: fakeSend, sendFile: fakeSend };
  const summary = await f.summary(c.convId);
  assert.equal((await dispatchSanadOutbox(deps, { gatewayConversationId: c.gatewayId })).sent, 1 + summary.kits.length * 2);
  const entries = (await f.db.collection('sanad_outbox').where('summaryId', '==', summaryIdFor(c.convId, f.ymd)).get()).docs;
  const expectedRefs: Record<string, string> = {};
  for (const row of entries) {
    const entry = row.data();
    if (entry.kitApplicationId) expectedRefs[gatewayMessageRef(session, entry.providerMessageId, env)] = entry.kitApplicationId;
    await recordSanadAck({ db: f.db, env }, { session, providerMessageId: entry.providerMessageId, level: 2, atMs: f.evening + 61_000 });
  }
  assert.deepEqual((await f.summary(c.convId)).kitRefs, expectedRefs);
  return summary.kits.map(kit => {
    const messages = entries.filter(row => row.data().kitApplicationId === kit.applicationId);
    return { ...kit,
      pdfRef: gatewayMessageRef(session, messages.find(row => row.data().document)!.data().providerMessageId, env),
      coverRef: gatewayMessageRef(session, messages.find(row => !row.data().document)!.data().providerMessageId, env) };
  });
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped daily summary emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('completed prefix skips conversation and kill reads while later customers build once', async f => {
    const c = await f.offer(undefined, true, 'kit'), batch = f.db.batch();
    const finished = new Set<string>();
    for (let n = 0; n < 100; n++) {
      const convId = `000-finished-${String(n).padStart(3, '0')}`;
      finished.add(convId);
      batch.set(f.db.doc(`sanad_subscriptions/${convId}`), { status: 'active' });
      batch.set(f.db.doc(`sanad_summaries/${summaryIdFor(convId, f.ymd)}`), n % 2
        ? { convId, status: 'skipped', reason: 'nothing_to_say' }
        : { convId, status: 'built', turnCommittedAtMs: f.evening });
    }
    await batch.commit();
    // Counts the finished customers' summary reads: each costs one batched read per run and nothing else.
    const finishedIds = new Set([...finished].map(convId => summaryIdFor(convId, f.ymd)));
    let summaryReads = 0;
    const db = new Proxy(f.db, { get(target, key) {
      if (key === 'doc') return (path: string) => {
        assert(!path.startsWith('sanad_conversations/000-finished-'), 'finished customers need no conversation read');
        return target.doc(path);
      };
      if (key === 'getAll') return (...args: Parameters<Firestore['getAll']>) => {
        for (const arg of args) {
          if (!('path' in arg)) continue;
          if (arg.path.startsWith('sanad_summaries/') && finishedIds.has(arg.id)) summaryReads++;
          else assert(!finished.has(arg.id), 'finished customers need no kill read');
        }
        return target.getAll(...args);
      };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const run = () => runSummaries({ ...f.deps, db, runtime }, { nowMs: f.evening });
    assert.equal((await run()).built, 1); assert.equal(summaryReads, 100);
    assert((await f.summary(c.convId)).turnCommittedAtMs !== undefined);
    const entries = await f.db.collection('sanad_outbox').get(); assert(entries.size > 0);
    assert.equal((await run()).built, 0); assert.equal(summaryReads, 200);
    assert.equal((await f.db.collection('sanad_outbox').get()).size, entries.size);
  });
  await scenario('quoted Monday kit PDF records Monday kit despite Tuesday also numbering its kit one', async f => {
    const c = await f.customer(); await f.offer(c, true, 'kit'); await f.offer(c, true, 'kit');
    await f.summaries();
    const [mondayKit, tuesdayKit] = await dispatchKitMessages(f, c), monday = await f.summary(c.convId);
    await c.summaryRef.update({ kits: [monday.kits.find(k => k.applicationId === mondayKit.applicationId)!] });
    const tuesday = '2026-11-24', tuesdayKitRef = gatewayMessageRef(session, 'synthetic-tuesday-kit-pdf', env);
    await f.db.doc(`sanad_summaries/${summaryIdFor(c.convId, tuesday)}`).set({ ...monday, ymd: tuesday,
      createdAtMs: f.evening + DAY, turnCommittedAtMs: f.evening + DAY, deliveredAtMs: f.evening + DAY + 1000,
      messageRef: gatewayMessageRef(session, 'synthetic-tuesday-summary', env),
      kitRefs: { [tuesdayKitRef]: tuesdayKit.applicationId }, kits: [{ ...monday.kits.find(k => k.applicationId === tuesdayKit.applicationId)!, n: 1 }] });
    const atMs = f.evening + DAY + 120_000, opts = { nowMs: atMs, inboundAtMs: atMs, inboundId: 'quoted-monday-kit-pdf' };
    assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت 1', { ...opts, quotedRef: mondayKit.pdfRef }), copy.kitSubmissionReplyAr(1, 'recorded'));
    assert.equal((await f.allocation(mondayKit.allocId)).submission?.itemRef, opts.inboundId);
    assert.equal((await f.allocation(tuesdayKit.allocId)).submission, null);
    assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت 1', { ...opts, quotedRef: mondayKit.coverRef }), copy.kitSubmissionReplyAr(1, 'already'));
  });
  await scenario('quoted bare submission on a kit PDF records that kit without asking for a number', async f => {
    const c = await f.customer(); await f.offer(c, true, 'kit'); await f.offer(c, true, 'kit');
    await f.summaries(); const [first, second] = await dispatchKitMessages(f, c);
    const atMs = f.evening + 120_000, opts = { nowMs: atMs, inboundAtMs: atMs, inboundId: 'quoted-bare-kit-pdf', quotedRef: second.pdfRef };
    assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت', opts), copy.kitSubmissionReplyAr(second.n, 'recorded'));
    assert.equal((await f.allocation(second.allocId)).submission?.itemRef, opts.inboundId);
    assert.equal((await f.allocation(first.allocId)).submission, null);
  });
  await scenario('quoted submission number two on kit one PDF returns not found without recording either kit', async f => {
    const c = await f.customer(); await f.offer(c, true, 'kit'); await f.offer(c, true, 'kit');
    await f.summaries(); const [first, second] = await dispatchKitMessages(f, c);
    const atMs = f.evening + 120_000, opts = { nowMs: atMs, inboundAtMs: atMs, inboundId: 'quoted-wrong-kit-number', quotedRef: first.pdfRef };
    assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت 2', opts), copy.kitSubmissionReplyAr(2, 'not_found'));
    const unknown = { ...opts, quotedRef: gatewayMessageRef(session, 'synthetic-unknown-kit-pdf', env) };
    assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت 1', unknown), copy.kitSubmissionReplyAr(1, 'not_found'));
    assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت', unknown), 'مش لاقي ملف تقديم وصلك في آخر 14 يوم.');
    const other = await f.customer();
    assert.equal(await replyToDaily(f.db, other.convId, 'قدّمت 1', opts), copy.kitSubmissionReplyAr(1, 'not_found'));
    for (const patch of [{ deliveredAtMs: atMs + 1 }, { deliveredAtMs: f.evening + 61_000, subjectId: 'old-subject' },
      { subjectId: c.subjectId, createdAtMs: atMs - 14 * DAY - 1 }]) {
      await c.summaryRef.update(patch);
      assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت 1', opts), copy.kitSubmissionReplyAr(1, 'not_found'));
    }
    assert.equal((await f.allocation(first.allocId)).submission, null);
    assert.equal((await f.allocation(second.allocId)).submission, null);
  });
  await scenario('quoted evening summary enables autopilot only after the existing consent and delivery checks', async f => {
    await f.db.doc('sanad_config/daily').update({ autopilotEnabled: true });
    const c = await f.customer();
    for (let n = 0; n < 5; n++) await f.offer(c);
    await f.summaries(); assert.deepEqual((await f.summary(c.convId)).offers, ['autopilot']);
    const providerMessageId = 'synthetic-quoted-autopilot-offer';
    const quotedRef = gatewayMessageRef(session, providerMessageId, env);
    const opts = { nowMs: f.evening + 120_000, inboundAtMs: f.evening + 120_000, inboundId: 'quoted-auto', quotedRef };
    const report = () => replyToDaily(f.db, c.convId, '1', opts);
    assert.equal(await report(), copy.DIGEST_CLARIFY);
    const deps: DispatchDeps = { ...f.dispatch(), runtimeFresh: async () => ({ ...runtime, dryRun: false }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }),
      send: async (_session, _address, _text, beforeSend) => { assert(await beforeSend()); return providerMessageId; } };
    assert.equal((await dispatchSanadOutbox(deps, { gatewayConversationId: c.gatewayId })).sent, 1);
    assert.equal((await f.summary(c.convId)).messageRef, quotedRef);
    assert.equal(await report(), copy.DIGEST_CLARIFY, 'dispatch alone does not establish delivery');
    await recordSanadAck({ db: f.db, env }, { session, providerMessageId, level: 2, atMs: f.evening + 61_000 });
    await c.ref.update({ 'state.applyConsent.decision': 'declined' });
    assert.equal(await report(), copy.DIGEST_CLARIFY);
    await c.ref.update({ 'state.applyConsent.decision': 'granted' });
    await f.db.doc(`sanad_subscriptions/${c.convId}`).update({ endsAtMs: opts.nowMs });
    assert.equal(await report(), copy.DIGEST_CLARIFY);
    await f.db.doc(`sanad_subscriptions/${c.convId}`).update({ endsAtMs: opts.nowMs + DAY });
    const answer = await runFunnelTurn({ db: f.db, blobStore: f.blobStore, env, runtime, nowMs: opts.nowMs }, {
      transport: 'gateway', chatKey: c.chatKey, numberKey: c.numberKey, gateway: c.gateway,
      input: { kind: 'inbound', adLead: false, message: { id: opts.inboundId, atMs: opts.inboundAtMs, kind: 'text', text: '1', file: null, quotedRef } },
    });
    assert(answer.status === 'ok'); assert.deepEqual(answer.replies, [{ kind: 'text', text: AUTOPILOT_ON }]);
    assert.equal((await c.ref.get()).data()?.state.autopilot.status, 'on');
  });

  await scenario('quoted dispatched bounce question binds one number only within its same day two hour window', async f => {
    const c = await f.customer(); await f.offer(c); await f.offer(c);
    await f.run(f.start); await f.run(f.start + 30 * 60_000); await f.summaries();
    const entry = (await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get()).docs[0];
    await ackEntry(f, entry.id);
    const question = await f.send(c, 'الإيميل رجع'); assert(question.status === 'ok');
    const pending = (await c.ref.get()).data()!.bounceClarify;
    assert.equal(pending.messageRef, undefined);
    const providerMessageId = 'synthetic-dispatched-bounce-question';
    const deps: DispatchDeps = { ...f.dispatch(f.evening + 90_000), runtimeFresh: async () => ({ ...runtime, dryRun: false }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }),
      send: async (_session, _address, text, beforeSend) => {
        assert(await beforeSend()); return text.includes('أنهي إيميل') ? providerMessageId : 'synthetic-bounce-summary';
      } };
    assert.equal((await dispatchSanadOutbox(deps, { gatewayConversationId: c.gatewayId })).sent, 2);
    const quotedRef = gatewayMessageRef(session, providerMessageId, env);
    assert.equal((await c.ref.get()).data()!.bounceClarify.messageRef, quotedRef);
    const opts = { nowMs: pending.atMs + 60_000, inboundAtMs: pending.atMs + 60_000, inboundId: 'quoted-bounce', quotedRef };
    for (const text of ['1 2', 'كله']) assert.equal(await replyToDaily(f.db, c.convId, text, opts), copy.DIGEST_CLARIFY);
    for (const atMs of [pending.atMs + 3 * 3_600_000, cairoAt('2026-11-24', '00:01')]) {
      assert.equal(await replyToDaily(f.db, c.convId, '2', { ...opts, nowMs: atMs, inboundAtMs: atMs }), copy.DIGEST_CLARIFY);
    }
    const sent = (await f.summary(c.convId)).sent;
    for (const item of sent) assert.equal((await f.allocation(item.allocId)).bounce, undefined);
    assert.equal(await replyToDaily(f.db, c.convId, '2', opts), copy.BOUNCE_CONFIRMED);
    assert((await f.allocation(sent.find(i => i.n === 2)!.allocId)).bounce);
    assert.equal((await f.allocation(sent.find(i => i.n === 1)!.allocId)).bounce, undefined);
    assert.equal((await c.ref.get()).data()!.bounceClarify, null);
  });

  await scenario('quoted latest weekly report accepts explicit interviews on a later day while an open digest waits', async f => {
    const c = await f.customer(); await f.offer(c); await f.offer(c);
    await f.run(f.start); await f.run(f.start + 30 * 60_000); await f.summaries();
    const entry = (await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get()).docs[0];
    await ackEntry(f, entry.id);
    const quotedRef = gatewayMessageRef(session, 'synthetic-latest-weekly-later-day', env);
    await c.summaryRef.update({ messageRef: quotedRef });
    const atMs = cairoAt('2026-11-29', '10:00'), summary = await f.summary(c.convId);
    const digest = (await f.db.doc(`sanad_digests/${digestIdFor(c.convId, f.ymd)}`).get()).data()!;
    await f.db.doc(`sanad_digests/${digestIdFor(c.convId, '2026-11-29')}`).set({ ...digest,
      ymd: '2026-11-29', createdAtMs: atMs - 1000, turnCommittedAtMs: atMs - 1000,
      messageRef: gatewayMessageRef(session, 'synthetic-new-open-digest', env) });
    const opts = { nowMs: atMs, inboundAtMs: atMs, inboundId: 'quoted-later-weekly', quotedRef };
    assert.equal(await replyToDaily(f.db, c.convId, '1', opts), copy.DIGEST_CLARIFY);
    for (const [n, text] of [[1, 'انترفيو 1'], [2, 'عندي مقابلة من 2']] as const) {
      assert.equal(await replyToDaily(f.db, c.convId, text, opts), copy.OUTCOME_RECORDED);
      assert((await f.allocation(summary.weekly!.asked.find(i => i.n === n)!.allocId)).outcomes.interview);
    }
  }, '2026-11-26');

  await scenario('quoted Monday kit submission records Monday item A instead of Tuesday item B', async f => {
    const c = await f.customer(); await f.offer(c, true, 'kit'); await f.offer(c, true, 'kit');
    await f.summaries(); const monday = await f.summary(c.convId), [a, b] = monday.kits;
    for (const kit of [a, b]) await deliverKit(f.db, kit.applicationId, { deliveryRef: `synthetic-${kit.n}`, atMs: f.evening + 1000 });
    const mondayRef = gatewayMessageRef(session, 'synthetic-monday-kits', env);
    await c.summaryRef.update({ kits: [{ ...a, n: 1 }], messageRef: mondayRef, deliveredAtMs: f.evening + 1000 });
    const tuesday = '2026-11-24', tuesdayRef = gatewayMessageRef(session, 'synthetic-tuesday-kits', env);
    await f.db.doc(`sanad_summaries/${summaryIdFor(c.convId, tuesday)}`).set({ ...monday, ymd: tuesday,
      createdAtMs: f.evening + DAY, turnCommittedAtMs: f.evening + DAY, deliveredAtMs: f.evening + DAY + 1000,
      messageRef: tuesdayRef, kits: [{ ...b, n: 1 }] });
    const atMs = f.evening + DAY + 60_000;
    const opts = { nowMs: atMs, inboundAtMs: atMs, inboundId: 'quoted-monday-submission' };
    for (const quotedRef of [gatewayMessageRef(session, 'unknown-kit-list', env), tuesdayRef]) {
      if (quotedRef === tuesdayRef) {
        await f.db.doc(`sanad_summaries/${summaryIdFor(c.convId, tuesday)}`).update({ subjectId: 'prior-subject' });
      }
      assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت 1', { ...opts, quotedRef }), copy.kitSubmissionReplyAr(1, 'not_found'));
      assert.equal((await f.allocation(a.allocId)).submission, null);
      assert.equal((await f.allocation(b.allocId)).submission, null);
    }
    await f.db.doc(`sanad_summaries/${summaryIdFor(c.convId, tuesday)}`).update({ subjectId: c.subjectId });
    assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت 1', { ...opts, quotedRef: mondayRef }), copy.kitSubmissionReplyAr(1, 'recorded'));
    assert.equal((await f.allocation(a.allocId)).submission?.itemRef, opts.inboundId);
    assert.equal((await f.allocation(b.allocId)).submission, null);
  });

  await scenario('off, time window, working days and budget keep summary inert', async f => {
    const c = await f.customer();
    await f.db.doc('sanad_config/daily').set({ enabled: false });
    let reads = 0;
    const db = new Proxy(f.db, { get(target, key) {
      if (key === 'doc') return (path: string) => { assert.equal(path, 'sanad_config/daily'); reads++; return target.doc(path); };
      throw new Error('Off summary touched another database operation');
    } });
    assert.equal((await runSummaries({ ...f.deps, db }, { nowMs: f.evening })).status, 'daily_disabled'); assert.equal(reads, 1);
    await f.db.doc('sanad_config/daily').set({ ...DEFAULT_DAILY_CONFIG, enabled: true });
    assert.equal((await f.summaries(cairoAt(f.ymd, '18:59'))).status, 'too_early');
    for (const time of ['21:00', '21:01']) assert.equal((await f.summaries(cairoAt(f.ymd, time))).status, 'too_late');
    assert.equal((await f.summaries(cairoAt('2026-11-27', '19:00'))).status, 'not_a_working_day');
    assert.equal((await f.summaries(f.evening, { holidays: new Set([f.ymd]) })).status, 'not_a_working_day');
    assert.equal((await f.summaries(f.evening, { budgetMs: 0 })).status, 'partial');
    assert(!(await c.summaryRef.get()).exists); assert.equal(f.prepared.length, 0);
  });
  await scenario('empty and ineligible customers have immutable skipped records and no messages', async f => {
    const empty = await f.customer();
    for (const reason of ['stopped', 'erased', 'not_opted_in', 'handoff'] as const) {
      const c = await f.customer();
      await c.ref.update(reason === 'stopped' ? { 'state.stoppedAtMs': f.start }
        : reason === 'erased' ? { 'state.erasureRequestedAtMs': f.start }
          : reason === 'not_opted_in' ? { 'state.paid': null } : { 'state.owner': 'human' });
      await f.summaries(); assert.equal((await f.summary(c.convId)).reason, reason);
    }
    assert.equal((await f.summary(empty.convId)).reason, 'nothing_to_say');
    assert.equal((await f.db.collection('sanad_outbox').get()).size, 0);
  });
  await scenario('concurrent builds publish once, stay immutable, close digest and resume a busy turn', async f => {
    const c = await f.customer(), email = await f.offer(c), kit = await f.offer(c, true, 'kit');
    await f.run(f.start); assert.equal((await f.allocation(email.a.allocId)).state, 'consumed');
    await c.ref.update({ lease: { owner: 'synthetic-busy', untilMs: f.evening + 300_000 } });
    await Promise.all([f.summaries(), f.summaries()]);
    const built = await f.summary(c.convId); assert.equal(built.sent.length, 1); assert.equal(built.kits.length, 1);
    assert.equal(built.turnCommittedAtMs, undefined);
    await c.ref.update({ lease: null }); await f.summaries(); await f.summaries();
    const content = JSON.stringify({ ...(await f.summary(c.convId)), turnCommittedAtMs: 0 });
    const before = await f.allocation(kit.a.allocId);
    for (const value of ['1', 'كله', 'لا']) {
      const reply = await f.send(c, value); assert(reply.status === 'ok');
      assert.deepEqual(reply.replies, [{ kind: 'text', text: copy.DIGEST_CLOSED }]);
    }
    assert.deepEqual(await f.allocation(kit.a.allocId), before);
    await f.db.doc(`sanad_postings/${email.a.sourcePostingId}`).update({ title: 'Changed title' });
    await f.summaries(); assert.equal(JSON.stringify({ ...(await f.summary(c.convId)), turnCommittedAtMs: 0 }), content);
    const outbox = await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get();
    assert.equal(outbox.size, 3); assert.equal(outbox.docs.filter(d => d.data().kitApplicationId === kit.a.applicationId).length, 2);
    assert(outbox.docs.every(d => d.data().turnKey === c.summaryRef.id && d.data().kind === 'proactive'));
  });
  await scenario('only ready kit with matching digest and approval hashes survives; hidden employer stays hidden', async f => {
    const c = await f.customer(), ready = await f.offer(c, true, 'kit'), changed = await f.offer(c, true, 'kit');
    const blocked = await f.offer(c, true, 'kit'), unapproved = await f.offer(c, false, 'kit');
    await f.db.doc(`sanad_vacancies/${ready.a.vacancyId}`).update({ confidential: true });
    await f.db.doc(`sanad_tailored/${changed.a.applicationId}`).update({ contentHash: 'changed' });
    await f.db.doc(`sanad_tailored/${blocked.a.applicationId}`).update({ status: 'needs_review' });
    await f.summaries(); const summary = await f.summary(c.convId);
    assert.deepEqual(summary.kits.map(k => k.applicationId), [ready.a.applicationId]);
    assert.equal(summary.kits[0].employerLabel, 'جهة سرية');
    const held = await f.allocation(changed.a.allocId); assert(held.needsReview); assert.equal(held.reviewReason, 'content_changed_after_approval');
    assert.equal((await f.allocation(blocked.a.allocId)).state, 'reserved'); assert.equal((await f.allocation(unapproved.a.allocId)).approvedAtMs, null);
    const raced = await f.customer(), k = await f.offer(raced, true, 'kit'), prepare = f.deps.prepare!;
    f.deps.prepare = async (...args) => { const record = await prepare(...args);
      await f.db.doc(`gateway_conversations/${raced.gatewayId}`).update({ 'sanad.stopInboundAtMs': f.start }); return record; };
    await f.summaries(); assert.equal((await f.summary(raced.convId)).reason, 'gateway_control');
    assert.equal((await f.db.collection('sanad_outbox').where('kitApplicationId', '==', k.a.applicationId).get()).size, 0);
  });
  await scenario('unanswered counts only digest email items released unapproved and extras remain extensible', async f => {
    const x = await f.offer(undefined, false);
    assert.equal((await releaseAllocation(f.db, x.a.allocId, { reason: 'unapproved', by: 'test', atMs: f.start + 1000 })).status, 'updated');
    await f.summaries(); assert.equal((await f.summary(x.convId)).unanswered, 1);
    const c = await f.customer();
    await runSummaries({ ...f.deps, runtime, extras: async () => ['معلومة إضافية'] }, { nowMs: f.evening });
    assert.deepEqual((await f.summary(c.convId)).extras, ['معلومة إضافية']);
  });
  // Review round 2, S3#16: an approved email whose send failed for good is reported, never a silent skipped summary.
  await scenario('a definite send failure builds a summary that reports it', async f => {
    const x = await f.offer(undefined, true);
    assert.equal((await releaseAllocation(f.db, x.a.allocId, { reason: 'send_failed', by: 'test', atMs: f.start + 1000 })).status, 'updated');
    await f.summaries();
    const built = await f.summary(x.convId);
    assert.equal(built.status, 'built'); assert.equal(built.failed, 1);
    assert(summaryTextAr(built).includes('الإرسال فشل فيها'));
  });
  await scenario('early ack joins summary and kit document at dispatch commit without nested ledger transactions', async f => {
    const x = await f.offer(undefined, true, 'kit'); await f.summaries();
    let serial = 0;
    const fakeSend = async (_session: string, _address: string, _payload: unknown, beforeSend: () => Promise<boolean>) => {
      assert(await beforeSend());
      const providerMessageId = `synthetic-early-summary-${++serial}`;
      await recordSanadAck({ db: f.db, env, now: () => f.evening + 60_000 }, { session, providerMessageId, level: 3, atMs: f.evening + 60_000 });
      return providerMessageId;
    };
    const deps: DispatchDeps = { ...f.dispatch(), blobStore: f.blobStore, runtimeFresh: async () => ({ ...runtime, dryRun: false }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), send: fakeSend, sendFile: fakeSend };
    assert.equal((await dispatchSanadOutbox(deps, { gatewayConversationId: x.gatewayId })).sent, 3);
    assert.equal((await f.summary(x.convId)).deliveredAtMs, f.evening + 60_000);
    assert.equal((await f.summary(x.convId)).messageRef, gatewayMessageRef(session, 'synthetic-early-summary-1', env),
      'the numbered summary reference is never replaced by its kit follow-ups');
    assert.deepEqual((await f.summary(x.convId)).kitRefs, {
      [gatewayMessageRef(session, 'synthetic-early-summary-2', env)]: x.a.applicationId,
      [gatewayMessageRef(session, 'synthetic-early-summary-3', env)]: x.a.applicationId,
    });
    const kit = await f.allocation(x.a.allocId); assert.equal(kit.state, 'delivered');
    assert.equal(kit.history.filter(h => h.by === 'kit_delivery').length, 1);
    const cover = (await f.db.collection('sanad_outbox').where('kitApplicationId', '==', x.a.applicationId).get()).docs.find(d => !d.data().document)!;
    assert.equal(cover.data().status, 'sent');
  });
  await scenario('weekly counts delivered kits and sent emails, keeping their own immutable numbering', async f => {
    const c = await f.customer(), email = await f.offer(c), kit = await f.offer(c, true, 'kit');
    await f.run(f.start);
    assert.equal((await deliverKit(f.db, kit.a.applicationId, { deliveryRef: 'synthetic-earlier-kit', atMs: f.start + 1000 })).status, 'updated');
    await f.summaries(); const summary = await f.summary(c.convId);
    assert.equal(summary.weekly?.emailsSent, 1); assert.equal(summary.weekly?.kitsDelivered, 1);
    assert.deepEqual(new Set(summary.weekly?.asked.map(i => i.allocId)), new Set([email.a.allocId, kit.a.allocId]));
    assert.equal(summary.kits.length, 0);
  }, '2026-11-26');
  await scenario('kit PDF caption carries apply link and submission number before the separate cover letter', async f => {
    const x = await f.offer(undefined, true, 'kit'); await f.summaries();
    const summary = await f.summary(x.convId), kit = summary.kits[0];
    const entries = (await f.db.collection('sanad_outbox').where('kitApplicationId', '==', kit.applicationId).get()).docs;
    const pdf = entries.find(d => d.data().document)!, cover = entries.find(d => !d.data().document)!;
    const caption = pdf.data().document.caption as string;
    assert(caption.includes(kit.title)); assert(caption.includes(kit.employerLabel)); assert(caption.includes(kit.applyUrl));
    assert(caption.includes(`لما تقدّم ابعتلي «قدّمت ${kit.n}»`)); assert(caption.length <= 900);
    assert(!caption.includes(kit.coverText)); assert(cover.data().text.includes(kit.coverText));
    assert.equal(cover.data().index, pdf.data().index + 1);
    await ackEntry(f, cover.id); assert.equal((await f.allocation(kit.allocId)).state, 'reserved');
    await ackEntry(f, pdf.id); assert.equal((await f.allocation(kit.allocId)).state, 'delivered');
  });
  await scenario('kit submission binds each number to the newest delivered current subject summary without another slot', async f => {
    const c = await f.customer(); for (let i = 0; i < 3; i++) await f.offer(c, true, 'kit');
    await f.summaries(); const summary = await f.summary(c.convId), kits = summary.kits;
    for (const kit of kits) assert.equal((await deliverKit(f.db, kit.applicationId, { deliveryRef: `synthetic-${kit.n}`, atMs: f.evening + 1000 })).status, 'updated');
    await c.summaryRef.update({ deliveredAtMs: f.evening + 1000 });
    const nextDay = '2026-11-24', newer = { ...summary, ymd: nextDay, createdAtMs: f.evening + DAY,
      turnCommittedAtMs: f.evening + DAY, deliveredAtMs: f.evening + DAY + 1000, kits: [{ ...kits[1], n: 1 }] };
    await f.db.doc(`sanad_summaries/${summaryIdFor(c.convId, nextDay)}`).set(newer);
    await f.db.doc(`sanad_summaries/${summaryIdFor(c.convId, '2026-11-25')}`).set({ ...newer, ymd: '2026-11-25', subjectId: 'erased-subject', kits: [{ ...kits[0], n: 1 }] });
    const undelivered = { ...newer, ymd: '2026-11-26', kits: [{ ...kits[0], n: 1 }] };
    delete (undelivered as Partial<Summary>).deliveredAtMs;
    await f.db.doc(`sanad_summaries/${summaryIdFor(c.convId, undelivered.ymd)}`).set(undelivered);
    const nowMs = f.evening + 4 * DAY, opts = { nowMs, inboundAtMs: nowMs, inboundId: 'synthetic-submission' };
    const ledgerBefore = (await f.db.collection('sanad_alloc_customer_day').get()).docs.map(d => d.data());
    assert.equal(await replyToDaily(f.db, c.convId, 'قدمت ١ و ٣!\u200F', opts), [1, 3].map(n => copy.kitSubmissionReplyAr(n, 'recorded')).join('\n'));
    assert.equal((await f.allocation(kits[0].allocId)).submission, null);
    for (const kit of [kits[1], kits[2]]) {
      const a = await f.allocation(kit.allocId); assert.equal(a.state, 'delivered'); assert.equal(a.submission?.itemRef, opts.inboundId);
      assert.equal(a.history.filter(h => h.by === 'kit_delivery').length, 1);
    }
    assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت 1', opts), copy.kitSubmissionReplyAr(1, 'already'));
    assert.equal(await replyToDaily(f.db, c.convId, 'قدّمت', opts), copy.KIT_SUBMISSION_WHICH);
    assert.equal(await replyToDaily(f.db, c.convId, 'قدمت 99', opts), copy.kitSubmissionReplyAr(99, 'not_found'));
    assert.deepEqual((await f.db.collection('sanad_alloc_customer_day').get()).docs.map(d => d.data()), ledgerBefore);
  });
  await scenario('kit submission refuses unacknowledged kits stale lists and old subjects', async f => {
    const x = await f.offer(undefined, true, 'kit'); await f.summaries();
    const opts = { nowMs: f.evening + 60_000, inboundAtMs: f.evening + 60_000, inboundId: 'synthetic-unavailable' };
    const report = () => replyToDaily(f.db, x.convId, 'قدمت 1', opts);
    assert.equal(await report(), copy.kitSubmissionReplyAr(1, 'not_found'));
    await x.summaryRef.update({ deliveredAtMs: f.evening + 1000 });
    assert.equal(await report(), copy.kitSubmissionReplyAr(1, 'not_found'));
    await deliverKit(f.db, x.a.applicationId, { deliveryRef: 'synthetic-delivered', atMs: f.evening + 1000 });
    for (const patch of [{ status: 'skipped' }, { status: 'built', subjectId: 'old-subject' },
      { subjectId: x.subjectId, createdAtMs: opts.nowMs - 14 * DAY - 1 }]) {
      await x.summaryRef.update(patch); assert.equal(await report(), copy.kitSubmissionReplyAr(1, 'not_found'));
    }
    assert.equal((await f.allocation(x.a.allocId)).submission, null);
  });
  await scenario('Thursday summary asks about its new kits and refuses outcomes until PDF delivery', async f => {
    const x = await f.offer(undefined, true, 'kit'); await f.summaries();
    const summary = await f.summary(x.convId), asked = summary.weekly!.asked.find(i => i.allocId === x.a.allocId)!;
    assert(asked); assert.equal(summary.weekly!.kitsDelivered, 0);
    const entries = (await f.db.collection('sanad_outbox').where('summaryId', '==', x.summaryRef.id).get()).docs;
    await ackEntry(f, entries.find(d => d.data().index === 0)!.id);
    const opts = { nowMs: f.evening + 60_000, inboundAtMs: f.evening + 60_000, inboundId: 'synthetic-outcome' };
    assert.equal(await replyToDaily(f.db, x.convId, `انترفيو ${asked.n}`, opts), copy.OUTCOME_CLARIFY);
    assert.deepEqual((await f.allocation(x.a.allocId)).outcomes, {});
    await ackEntry(f, entries.find(d => d.data().document)!.id);
    assert.equal(await replyToDaily(f.db, x.convId, `انترفيو ${asked.n}`, opts), copy.OUTCOME_RECORDED);
    assert.equal(await replyToDaily(f.db, x.convId, `${asked.n}`, opts), copy.OUTCOME_RECORDED);
    assert.equal(await replyToDaily(f.db, x.convId, `انترفيو ${asked.n}`, opts), copy.OUTCOME_ALREADY);
    assert.deepEqual((await f.summary(x.convId)).weekly, summary.weekly);
  }, '2026-11-26');
  await scenario('quoted weekly outcomes bind only to the current delivered summary', async f => {
    const x = await f.offer(); await f.run(f.start); await f.summaries();
    const summary = await f.summary(x.convId), n = summary.weekly!.asked[0].n;
    const entry = (await f.db.collection('sanad_outbox').where('summaryId', '==', x.summaryRef.id).get()).docs.find(d => d.data().index === 0)!;
    await ackEntry(f, entry.id);
    const currentRef = gatewayMessageRef(session, 'current-weekly', env), oldRef = gatewayMessageRef(session, 'older-weekly', env);
    await x.summaryRef.update({ messageRef: currentRef });
    await f.db.doc(`sanad_summaries/${summaryIdFor(x.convId, '2026-11-19')}`).set({ ...summary,
      ymd: '2026-11-19', createdAtMs: f.evening - 7 * DAY, deliveredAtMs: f.evening - 7 * DAY, messageRef: oldRef });
    const opts = { nowMs: f.evening + 60_000, inboundAtMs: f.evening + 60_000, inboundId: 'synthetic-quoted-weekly' };
    for (const quotedRef of [oldRef, gatewayMessageRef(session, 'not-a-list', env)]) {
      for (const text of [`${n}`, `انترفيو ${n}`, 'لا']) {
        assert.equal(await replyToDaily(f.db, x.convId, text, { ...opts, quotedRef }), copy.DIGEST_CLARIFY);
        assert.deepEqual((await f.allocation(x.a.allocId)).outcomes, {});
      }
    }
    assert.equal(await replyToDaily(f.db, x.convId, `${n}`, { ...opts, quotedRef: currentRef }), copy.OUTCOME_RECORDED);
    assert((await f.allocation(x.a.allocId)).outcomes.called);
  }, '2026-11-26');
  await scenario('digest plus summary and three kits take two slots; third proactive turn is capped, including production dry', async f => {
    const c = await f.customer(); for (let n = 0; n < 3; n++) await f.offer(c, true, 'kit');
    await f.summaries();
    // A digest goes stale at the ack deadline (13:00 by default); move it past this 19:01 dispatch so the
    // synthetic digest still counts as a live proactive turn for the cap.
    await f.db.doc('sanad_config/alloc').set({ workEndLocal: '23:00', ackDeadlineLocal: '20:00' });
    const entries = await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get();
    const { summaryId: _summaryId, kitApplicationId: _kit, document: _document, ...base } = entries.docs.find(d => d.data().index === 0)!.data();
    const digestId = digestIdFor(c.convId, f.ymd);
    await f.db.doc('sanad_outbox/synthetic-digest').set({ ...base, digestId, turnKey: digestId, createdAtMs: f.start });
    await f.db.doc('sanad_outbox/synthetic-third').set({ ...base, turnKey: 'third', createdAtMs: f.evening + 30_000 });
    let calls = 0;
    const deps = { ...f.dispatch(), env: { ...env, NODE_ENV: 'production' }, runtimeFresh: async () => ({ ...runtime, dryRun: false }),
      send: async () => { calls++; throw new Error('production summary sent'); } };
    const result = await dispatchSanadOutbox(deps, { gatewayConversationId: c.gatewayId });
    assert.equal(result.dryRun, 8); assert.equal(calls, 0);
    assert.equal((await f.db.doc('sanad_outbox/synthetic-third').get()).data()?.reason, 'customer_daily_cap');
    assert.equal((await f.db.doc(`sanad_outbox_daily/${c.convId}_${outboxCairoDay(f.evening)}`).get()).data()?.count, 2);
    for (const entry of entries.docs) assert.equal((await entry.ref.get()).data()?.status, 'dry_run');
  });
  await scenario('kit ack consumes once, duplicate acks are harmless, pending ack survives crash before/after ledger', async f => {
    const c = await f.customer(), x = await f.offer(c, true, 'kit'); await f.summaries();
    const entry = (await f.db.collection('sanad_outbox').where('kitApplicationId', '==', x.a.applicationId).get()).docs.find(d => d.data().document)!;
    const providerMessageId = await ackEntry(f, entry.id);
    assert.equal((await f.summary(c.convId)).deliveredAtMs, f.evening + 30_000);
    const consumed = await f.allocation(x.a.allocId); assert.equal(consumed.state, 'delivered'); assert.equal(consumed.deliveryRef, entry.id);
    await Promise.all([2, 3, 2].map(level => recordSanadAck({ db: f.db, env }, { session, providerMessageId, level: level as 2 | 3, atMs: f.evening + 2000 })));
    assert.deepEqual(await f.allocation(x.a.allocId), consumed);
    const other = await f.customer(), pendingKit = await f.offer(other, true, 'kit'); await f.summaries();
    const pending = (await f.db.collection('sanad_outbox').where('kitApplicationId', '==', pendingKit.a.applicationId).get()).docs.find(d => d.data().document)!;
    // Commit just the durable ack half, then emulate a process death before calling the ledger.
    await f.db.runTransaction(async tx => { await recordSummaryDelivery(f.db, tx, pending.id, pending.data(), f.evening + 1000); });
    assert.equal((await f.allocation(pendingKit.a.allocId)).state, 'reserved');
    await assert.rejects(applyKitDelivery(f.db, pending.id, async () => { throw new Error('synthetic crash'); }));
    await retryKitDeliveries(f.db, { withinBudget: () => true }); assert.equal((await f.allocation(pendingKit.a.allocId)).state, 'delivered');
    // Death after the ledger commit but before clearing pending is also safe.
    await pending.ref.update({ kitDeliveryPending: true }); await f.summaries(cairoAt('2026-11-27', '10:00'));
    assert.equal((await pending.ref.get()).data()?.kitDeliveryPending, false);
    assert.equal((await f.allocation(pendingKit.a.allocId)).history.filter(h => h.by === 'kit_delivery').length, 1);
  });
  await scenario('bounce binds sole recent email, holds only its customer, and reports deduplicate until admin confirms or releases', async f => {
    const x = await f.offer(), other = await f.offer(); await f.run(f.start);
    // A second customer's queued allocation now points at the same inbox, as in a merged vacancy.
    await f.db.doc(`sanad_allocations/${other.a.allocId}`).update({ state: 'reserved', inboxKey: x.a.inboxKey, applyInbox: x.a.applyInbox, consumedAtMs: null });
    await f.db.doc(`sanad_postings/${other.a.sourcePostingId}`).update({ applyEmail: x.a.applyInbox });
    await f.summaries();
    const opts = { nowMs: f.evening + 60_000, inboundAtMs: f.evening + 60_000, inboundId: 'synthetic-repeat' };
    assert.equal(await replyToDaily(f.db, x.convId, 'الإيميل رجع', opts), copy.BOUNCE_CONFIRMED);
    assert.equal((await f.allocation(x.a.allocId)).state, 'consumed'); assert((await f.allocation(x.a.allocId)).bounce);
    assert.equal((await f.allocation(other.a.allocId)).state, 'reserved');
    const suppression = f.db.doc(`sanad_suppressed_inboxes/${x.a.inboxKey}`);
    assert.equal((await suppression.get()).data()?.reports, 1);
    assert.equal((await suppression.get()).data()?.releasedAtMs, opts.nowMs, 'unaffected reservations do not leave cleanup pending');
    await replyToDaily(f.db, x.convId, 'الإيميل رجع', opts); assert.equal((await suppression.get()).data()?.reports, 1);
    await replyToDaily(f.db, x.convId, 'الإيميل رجع', { ...opts, inboundId: 'synthetic-repeat-2' }); assert.equal((await suppression.get()).data()?.reports, 2);
    const newcomer = await f.customer();
    await f.db.doc('sanad_oauth_tokens/' + newcomer.convId).set({ status: 'connected', subjectId: newcomer.subjectId });
    const reserve = (convId: string) => reserveAllocation(f.db, { convId, vacancyId: x.a.vacancyId,
      sourcePostingId: x.a.sourcePostingId, channel: 'email', score: 90, tieBreak: 'synthetic', policyVersion: 'test', runId: 'test', nowMs: f.start });
    assert.equal((await reserve(newcomer.convId)).status, 'reserved');
    assert.equal((await suppression.get()).data()?.status, 'pending');
    assert.equal(suppressionApplies((await suppression.get()).data(), 'live', x.convId), true);
    assert.equal(suppressionApplies((await suppression.get()).data(), 'live', other.convId), false);
    assert.equal(await decideInboxSuppression(f.db, suppression.id, 'confirm', { by: 'synthetic-admin', nowMs: f.start }), true);
    assert.equal((await f.allocation(other.a.allocId)).releaseReason, 'vacancy_changed');
    const blockedCustomer = await f.customer();
    await f.db.doc('sanad_oauth_tokens/' + blockedCustomer.convId).set({ status: 'connected', subjectId: blockedCustomer.subjectId });
    const blockedReserve = await reserveAllocation(f.db, { convId: blockedCustomer.convId, vacancyId: x.a.vacancyId,
      sourcePostingId: x.a.sourcePostingId, channel: 'email', score: 90, tieBreak: 'synthetic', policyVersion: 'test', runId: 'test', nowMs: f.start });
    assert.equal(blockedReserve.status, 'refused');
    assert(blockedReserve.status === 'refused' && blockedReserve.reason === 'inbox_suppressed');
    assert.equal((await suppression.get()).data()?.decidedBy, 'synthetic-admin');
    // Requeue a synthetic reserved item to verify J-T2 still independently checks suppression.
    await f.db.doc(`sanad_allocations/${other.a.allocId}`).update({ state: 'reserved' });
    const before = f.sent.length; await f.run(f.start + 40 * 60_000); assert.equal(f.sent.length, before);
    assert.equal(await decideInboxSuppression(f.db, suppression.id, 'release', { by: 'synthetic-admin', nowMs: f.start }), true);
    assert.equal(suppressionApplies((await suppression.get()).data(), 'live', x.convId), false);
    assert.equal(suppressionApplies((await suppression.get()).data(), 'live', other.convId), false);
    assert.equal((await reserve(blockedCustomer.convId)).status, 'reserved');
    assert.equal((await suppression.get()).data()?.reports, 2);
  });
  for (const decision of ['pending', 'confirm', 'release'] as const) {
    await scenario(`one bounce with ${decision}: send queue skips only reporter, everyone after confirmation, nobody after release`, async f => {
      const x = await f.offer(); await f.run(f.start);
      const own = await f.offer(x), other = await f.offer();
      // Synthetic same-inbox future items bypass only the independent reapply cooldown at reservation time.
      for (const item of [own, other]) {
        await f.db.doc(`sanad_allocations/${item.a.allocId}`).update({ inboxKey: x.a.inboxKey, applyInbox: x.a.applyInbox });
        await f.db.doc(`sanad_postings/${item.a.sourcePostingId}`).update({ applyEmail: x.a.applyInbox });
      }
      assert(await reportBounce(f.db, x.convId, x.subjectId, await f.allocation(x.a.allocId), { atMs: f.start, inboundId: 'synthetic-bounce' }));
      assert.equal((await f.allocation(own.a.allocId)).state, 'released');
      assert.equal((await f.allocation(other.a.allocId)).state, 'reserved');
      if (decision !== 'pending') await decideInboxSuppression(f.db, x.a.inboxKey!, decision, { by: 'synthetic-admin', nowMs: f.start });
      // Independently exercise the queue's suppression check with a dry sender, without spending ledger slots again.
      for (const item of [own, other]) await f.db.doc(`sanad_allocations/${item.a.allocId}`).update({ state: 'reserved' });
      await f.run(f.start + 40 * 60_000, { sender: dryMailSender(f.db) });
      const recorded = (await f.db.collection('sanad_dry_sends').get()).docs.map(d => d.id).sort();
      assert.deepEqual(recorded, (decision === 'confirm' ? [] : decision === 'pending'
        ? [other.a.applicationId] : [own.a.applicationId, other.a.applicationId]).sort());
    });
  }
  await scenario('test-scope report and admin confirmation never suppress or release live customers', async f => {
    await f.db.doc('sanad_config/alloc').update({ includeTest: true });
    await f.db.doc('sanad_config/daily').update({ testScope: true });
    const staff = await f.customer(); await f.db.doc(`sanad_subscriptions/${staff.convId}`).update({ test: true });
    const x = await f.offer(staff); await f.run(f.start);
    const live = await f.offer(undefined, true, 'email', { inbox: x.a.applyInbox! });
    const peer = await f.customer(); await f.db.doc(`sanad_subscriptions/${peer.convId}`).update({ test: true });
    const test = await f.offer(peer, true, 'email', { inbox: x.a.applyInbox! });
    assert(await reportBounce(f.db, staff.convId, staff.subjectId, await f.allocation(x.a.allocId), { atMs: f.start, inboundId: 'synthetic-test-bounce' }));
    assert.equal((await f.allocation(live.a.allocId)).state, 'reserved');
    assert.equal((await f.allocation(test.a.allocId)).state, 'reserved');
    const suppressionId = `test__${x.a.inboxKey}`;
    await decideInboxSuppression(f.db, suppressionId, 'confirm', { by: 'synthetic-admin', nowMs: f.start });
    assert.equal((await f.allocation(test.a.allocId)).state, 'released');
    assert.equal((await f.allocation(live.a.allocId)).state, 'reserved');
    await f.run(f.start + 40 * 60_000);
    assert(f.sent.some(s => s.convId === live.convId && s.message.to === x.a.applyInbox));
    await decideInboxSuppression(f.db, suppressionId, 'release', { by: 'synthetic-admin', nowMs: f.start });
    assert.equal((await f.db.doc(`sanad_suppressed_inboxes/${suppressionId}`).get()).data()?.status, 'released');
  });
  await scenario('admin release fences stale bounce cleanup and a new report reopens only the reporter hold', async f => {
    const x = await f.offer(); await f.run(f.start);
    const other = await f.offer(undefined, true, 'email', { inbox: x.a.applyInbox! });
    const input = { atMs: f.start, inboundId: 'synthetic-first-report' };
    assert(await reportBounce(f.db, x.convId, x.subjectId, await f.allocation(x.a.allocId), input));
    const ref = f.db.doc(`sanad_suppressed_inboxes/${x.a.inboxKey}`), revision = (await ref.get()).data()!.revision;
    await decideInboxSuppression(f.db, ref.id, 'release', { by: 'synthetic-admin', nowMs: f.start });
    assert.equal((await releaseAllocation(f.db, other.a.allocId, { reason: 'vacancy_changed', by: 'bounce', atMs: f.start,
      bounceSuppression: { id: ref.id, revision } })).status, 'stale');
    assert.equal((await f.allocation(other.a.allocId)).state, 'reserved');
    // Retrying the same inbound cannot undo the admin's release or increment reports.
    assert(await reportBounce(f.db, x.convId, x.subjectId, await f.allocation(x.a.allocId), input));
    assert.equal((await ref.get()).data()?.status, 'released');
    assert(await reportBounce(f.db, x.convId, x.subjectId, await f.allocation(x.a.allocId), { ...input, inboundId: 'synthetic-new-report' }));
    const reopened = (await ref.get()).data();
    assert.equal(reopened?.reports, 2); assert.equal(reopened?.status, 'pending');
    assert.equal(suppressionApplies(reopened, 'live', x.convId), true);
    assert.equal(suppressionApplies(reopened, 'live', other.convId), false);
  });
  await scenario('bounce number requires delivered latest summary; ambiguous no-number clarifies then binds exactly that list', async f => {
    const c = await f.customer(), first = await f.offer(c), second = await f.offer(c);
    await f.run(f.start); await f.run(f.start + 30 * 60_000); await f.summaries();
    assert.equal(await replyToDaily(f.db, c.convId, 'الإيميل رجع 2', { nowMs: f.evening + 1000, inboundAtMs: f.evening + 1000, inboundId: 'before-ack' }), copy.BOUNCE_NOT_FOUND);
    const entry = (await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get()).docs[0]; await ackEntry(f, entry.id);
    const summary = await f.summary(c.convId); assert.equal(summary.sent.length, 2);
    const clarification = await f.send(c, 'الإيميل رجع'); assert(clarification.status === 'ok');
    assert(clarification.replies[0].kind === 'text' && clarification.replies[0].text.includes('أنهي إيميل'));
    // The pending question never captures a multi-number reply, nor a number outside its same-day 2-hour window:
    // either would suppress an employer inbox from a reply meant for a different list.
    const pendingAt = (await f.db.doc(`sanad_conversations/${c.convId}`).get()).data()!.bounceClarify.atMs as number;
    for (const [text, at, id] of [['1 2', pendingAt + 60_000, 'multi'], ['2', pendingAt + 3 * 3_600_000, 'late']] as const)
      assert.notEqual(await replyToDaily(f.db, c.convId, text, { nowMs: at, inboundAtMs: at, inboundId: id }), copy.BOUNCE_CONFIRMED);
    for (const x of [first, second]) assert.equal((await f.allocation(x.a.allocId)).bounce, undefined);
    const bound = summary.sent[1]; const reply = await f.send(c, '٢'); assert(reply.status === 'ok'); assert.deepEqual(reply.replies, [{ kind: 'text', text: copy.BOUNCE_CONFIRMED }]);
    assert((await f.allocation(bound.allocId)).bounce);
    const unbound = [first, second].find(x => x.a.allocId !== bound.allocId)!; assert.equal((await f.allocation(unbound.a.allocId)).bounce, undefined);
    const explicit = await f.send(c, 'رقم 1 رجع'); assert(explicit.status === 'ok'); assert.deepEqual(explicit.replies, [{ kind: 'text', text: copy.BOUNCE_CONFIRMED }]);
    const none = await f.customer(); const answer = await f.send(none, 'bounce'); assert(answer.status === 'ok'); assert.deepEqual(answer.replies, [{ kind: 'text', text: copy.BOUNCE_NOT_FOUND }]);
  });
  await scenario('suppression release is bounded at 200 and cron finishes the remaining reservations', async f => {
    const x = await f.offer();
    const batch = f.db.batch();
    for (let i = 0; i < 205; i++) { const allocId = `synthetic-clone-${i}`;
      batch.set(f.db.doc(`sanad_allocations/${allocId}`), { ...await f.allocation(x.a.allocId), allocId, applicationId: `${allocId}_v1` }); }
    batch.set(f.db.doc(`sanad_suppressed_inboxes/${x.a.inboxKey}`), { inboxKey: x.a.inboxKey, status: 'confirmed', reason: 'customer_bounce', atMs: f.start, reports: 1, releasedAtMs: null, releaseCursor: null });
    await batch.commit();
    assert.equal(await releaseSuppressedInbox(f.db, x.a.inboxKey!, { nowMs: f.start, limit: 500 }), 200);
    const remaining = () => f.db.collection('sanad_allocations').where('inboxKey', '==', x.a.inboxKey).where('state', '==', 'reserved').get();
    assert.equal((await remaining()).size, 6); await f.summaries(f.start); assert.equal((await remaining()).size, 0);
  });
  for (const day of ['2026-11-26', '2026-11-25']) await scenario('last working day includes immutable weekly list and item-bound outcomes only after delivery', async f => {
    const c = await f.customer();
    const emails = []; for (let n = 0; n < 5; n++) emails.push(await f.offer(c));
    for (let n = 0; n < 5; n++) await f.run(f.start + n * 30 * 60_000);
    const holidays = day === '2026-11-25' ? new Set(['2026-11-26']) : new Set<string>();
    await f.summaries(f.evening, { holidays }); const summary = await f.summary(c.convId);
    assert.equal(summary.weekly?.emailsSent, 5); assert.equal(summary.weekly?.asked.length, 5);
    const before = await f.send(c, '2 5'); assert(before.status === 'ok'); assert.deepEqual(before.replies, [{ kind: 'text', text: copy.DIGEST_CLOSED }]);
    const entry = (await f.db.collection('sanad_outbox').where('summaryId', '==', c.summaryRef.id).get()).docs[0]; await ackEntry(f, entry.id);
    const reply = await f.send(c, '2 5'); assert(reply.status === 'ok'); assert.deepEqual(reply.replies, [{ kind: 'text', text: copy.OUTCOME_RECORDED }]);
    const repeat = await f.send(c, '2 5'); assert(repeat.status === 'ok'); assert.deepEqual(repeat.replies, [{ kind: 'text', text: copy.OUTCOME_ALREADY }]);
    for (const n of [2, 5]) assert((await f.allocation(summary.weekly!.asked[n - 1].allocId)).outcomes.called);
    const interview = await f.send(c, 'انترفيو 2'); assert(interview.status === 'ok'); assert((await f.allocation(summary.weekly!.asked[1].allocId)).outcomes.interview);
    for (const value of ['محدش', 'لا', 'لسه']) { const no = await f.send(c, value); assert(no.status === 'ok'); assert.deepEqual(no.replies, [{ kind: 'text', text: copy.OUTCOME_NONE }]); }
    const invalid = await f.send(c, '1 99'); assert(invalid.status === 'ok'); assert.deepEqual(invalid.replies, [{ kind: 'text', text: copy.OUTCOME_CLARIFY }]);
    const staleAt = f.evening + 8 * DAY;
    assert.equal(await replyToDaily(f.db, c.convId, 'انترفيو 2', { nowMs: staleAt, inboundAtMs: staleAt, inboundId: 'stale-weekly' }), copy.OUTCOME_CLARIFY);
    assert.deepEqual((await f.summary(c.convId)).weekly, summary.weekly);
  }, day);
  await scenario('purge removes summaries and bounce reports but keeps anonymous suppression', async f => {
    const x = await f.offer(); await f.run(f.start); await f.summaries();
    await f.send(x, 'bounce'); await f.send(x, 'امسح بياناتي', f.evening + 120_000);
    await purgeConversation({ db: f.db, blobStore: f.blobStore }, x.convId, 'erasure', f.evening + 180_000);
    assert(!(await x.summaryRef.get()).exists);
    assert.equal((await f.db.collection('sanad_bounce_reports').where('convId', '==', x.convId).get()).size, 0);
    assert((await f.db.doc(`sanad_suppressed_inboxes/${x.a.inboxKey}`).get()).exists);
  });
  // (ب)+(ج) DECISIONS #83/#84: an approved kit is delivered in the approval turn itself — PDF and
  // link ride the customer's reply, the ack marks the allocation delivered, and the evening
  // summary never repeats it.
  await scenario('approved kit is delivered in the approval turn and never repeated by the summary', async f => {
    const x = await f.offer(undefined, false, 'kit');
    await f.db.doc(`sanad_postings/${x.a.sourcePostingId}`).update({ source: 'telegram',
      description: 'مطلوب محاسب خبرة 3 سنين. للتقديم ابعت سيرتك على واتساب 01001234567' });
    const approve = (atMs: number, inboundId: string) => runFunnelTurn({ db: f.db, blobStore: f.blobStore, env,
      runtime, nowMs: atMs, prepare: f.deps.prepare },
      { transport: 'gateway', chatKey: x.chatKey, numberKey: x.numberKey, gateway: x.gateway,
        input: { kind: 'inbound', adLead: false, message: { id: inboundId, atMs, kind: 'text', text: '1', file: null } } });
    const turn = await approve(f.start + 30 * 60_000, 'mj-approve-1');
    assert.equal(turn.status, 'ok');
    if (turn.status !== 'ok') return;
    const docReply = turn.replies.find(reply => reply.kind === 'document');
    assert(docReply?.kind === 'document' && docReply.kitApplicationId === x.a.applicationId, 'the approval turn carries the kit document');
    const coverReply = turn.replies.find(reply => reply.kind === 'text' && reply.kitApplicationId === x.a.applicationId);
    assert(coverReply?.kind === 'text', 'the approval turn carries the kit cover text');
    const ack = turn.replies.find(reply => reply.kind === 'text' && !reply.kitApplicationId);
    assert(ack?.kind === 'text' && ack.text.includes('وصلوك') && !ack.text.includes('ملخص'),
      'the acknowledgement says the kit arrived now and never promises it for the evening summary');
    // The link rides in the document caption; the cover repeats it only when the caption could not hold it.
    assert(docReply.caption.includes('https://example.test/apply') || coverReply.text.includes('https://example.test/apply'),
      'the customer gets the apply link with the kit');
    assert(coverReply.kind === 'text' && coverReply.text.includes('مطلوب محاسب خبرة 3 سنين'), 'the telegram post text rides with the kit (ج)');
    const kitEntries = async () => (await f.db.collection('sanad_outbox').where('convId', '==', x.convId)
      .where('kitApplicationId', '==', x.a.applicationId).get()).docs;
    let queued = await kitEntries();
    assert.equal(queued.length, 2, 'document and cover text are queued once');
    assert(queued.every(d => !d.data().summaryId), 'immediate kit entries are not bound to a summary');

    const again = await approve(f.start + 35 * 60_000, 'mj-approve-2');
    assert(again.status === 'ok' && !again.replies.some(reply => reply.kind === 'document'), 'a duplicate approval sends nothing twice');
    queued = await kitEntries();
    assert.equal(queued.length, 2, 'the outbox still holds exactly one kit delivery');

    let serial = 0;
    const fakeSend = async (_session: string, _address: string, _payload: unknown, beforeSend: () => Promise<boolean>) => {
      assert(await beforeSend()); return `synthetic-mj-${++serial}`;
    };
    const deps: DispatchDeps = { ...f.dispatch(), blobStore: f.blobStore, runtimeFresh: async () => ({ ...runtime, dryRun: false }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), send: fakeSend, sendFile: fakeSend };
    const dispatched = await dispatchSanadOutbox(deps, { gatewayConversationId: x.gatewayId });
    // Both approval turns acknowledge in text; only the first carries the kit document and cover.
    assert.equal(dispatched.sent, 4, 'two approval acknowledgements, one kit document and one cover text send');
    const pdfEntry = queued.find(d => d.data().document)!, coverEntry = queued.find(d => !d.data().document)!;
    await ackEntry(f, coverEntry.id);
    assert.equal((await f.allocation(x.a.allocId)).state, 'reserved', 'the cover text alone never proves kit delivery');
    await ackEntry(f, pdfEntry.id);
    const delivered = await f.allocation(x.a.allocId);
    assert.equal(delivered.state, 'delivered', 'the PDF ack marks the allocation delivered in the same flow');
    assert.equal(delivered.deliveryRef, pdfEntry.id);

    await f.summaries();
    const summary = await f.summary(x.convId);
    assert(summary, 'the evening summary still builds for the conversation');
    assert(!summary.kits.some(k => k.applicationId === x.a.applicationId), 'a delivered kit never reappears in the summary');
  });
}
main().catch((error) => { console.error('Daily summary emulator suite failed', error); process.exitCode = 1; });
