import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import type { WahaMessagePayload, WahaWebhookEnvelope } from '../types/gateway';
import { tinyDocx, tinyPdf } from './sanad-funnel-fixtures';
import { DOCX_MIME } from '../sanad/funnel/docx-text';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, fakeKek, startFakeGoogle } from './sanad-gmail-fixtures';
import { readGmailConfig } from '../sanad/gmail/config';
import { OAUTH, readGmailToken, SANAD_GMAIL_SCOPES, type GmailToken } from '../sanad/gmail/oauth';
import { sealSecret, tokenAad } from '../sanad/gmail/token-crypto';
import { GMAIL_DISCONNECTED } from '../sanad/gmail/commands';
import { OFF_GATE, type SanadGatewayGate } from '../sanad/gateway/config';

async function scenario(name: string, run: () => Promise<void>) {
  await run(); console.log(`✓ ${name}`);
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('Skipped gateway worker: FIRESTORE_EMULATOR_HOST not set'); return;
  }
  // Bind default-app users to the emulator and start gRPC before gateway modules try REST settings.
  const app = initializeApp({ projectId: 'demo-sanad' }), db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  const { saveGatewayInboundMessage: save, saveGatewayOutboundMessage: outbound } = await import('../gateway/save');
  const { processGatewayConversation: processConversation } = await import('../sanad/gateway/worker');
  const { conversationIdFor } = await import('../sanad/funnel/ids');
  const { fakeProvider } = await import('../sanad/llm/fake');
  const { memoryBlobStore } = await import('../sanad/storage/blob-store');
  const { readFileForSubject } = await import('../sanad/storage/files');
  const { flipToHuman } = await import('../sanad/gateway/ownership');
  const { dispatchSanadOutbox } = await import('../sanad/gateway/dispatch');
  const { acquireLease, releaseLease, commitTurn } = await import('../sanad/funnel/store');
  const copy = await import('../sanad/funnel/copy');
  const session = `worker-${randomUUID().slice(0, 8)}`, NOW = Date.now();
  process.env.SANAD_ID_PEPPER = 'gateway-worker-test-only-'.repeat(3);
  const env = { NODE_ENV: 'test', SANAD_ID_PEPPER: process.env.SANAD_ID_PEPPER, SANAD_GATEWAY_SESSIONS: session };
  const blobStore = memoryBlobStore();
  const provider = fakeProvider({ isCv: true, track: 'accounting', roleIds: ['acc_cost'], years: 5, cityText: 'القاهرة',
    gender: 'male', militaryStatus: null, nationality: null, certificates: [], skills: ['excel'],
    currentEmployer: null, summaryAr: 'محاسب تكاليف تجريبي', facts: [{ type: 'role', valueAr: 'محاسب تكاليف' }] });
  let clock = NOW + 100_000, serial = 0, fetches = 0, failLlm = false;
  const deps = { db, blobStore, env, nowMs: () => ++clock, runtime: { enabled: true, killed: false, dryRun: true }, search: null,
    llm: { providersFor: () => [{ ...provider, async structured(req: Parameters<typeof provider.structured>[0]) {
      if (failLlm) { failLlm = false; throw new TypeError('private customer text must never be saved'); }
      return provider.structured(req);
    } }], transcribersFor: () => [] },
    fetchMedia: async (input: { maxBytes: number; mimeType: string | null }) => { fetches++; assert.equal(input.maxBytes, 10 * 1024 * 1024); return input.mimeType === DOCX_MIME ? tinyDocx() : tinyPdf(); },
    moderatorActive: async (brandId: string) => { assert.equal(brandId, 'test'); return true; } };
  const live = { routing: 'live' as const, goLiveAtMs: NOW - 1000 };
  const phone = (n: number) => '201' + String(n).padStart(9, '0');
  // Use the real normalizer, so the fixture does not assume the gateway ID encoding.
  const { buildGatewayConversationId } = await import('../gateway/normalize');
  const id = (n: number) => buildGatewayConversationId(session, phone(n));
  const gateway = (n: number) => db.collection('gateway_conversations').doc(id(n));
  const conversation = (n: number) => db.collection('sanad_conversations').doc(conversationIdFor('gateway', id(n), env));
  const outbox = async (n: number) => (await db.collection('sanad_outbox').where('gatewayConversationId', '==', id(n)).get())
    .docs.map(d => d.data() as { text: string; status: string; ownerSeq: number; createdAtMs: number; index: number; reason?: string })
    .sort((a, b) => a.createdAtMs - b.createdAtMs || a.index - b.index);
  async function inbound(n: number, body: string, patch: Partial<WahaMessagePayload> = {}, gate: SanadGatewayGate = live) {
    // Real customer replies follow the dispatch clock; retain explicit timestamps for ordering/staleness cases.
    clock = Math.ceil((clock + 1) / 1000) * 1000;
    const envelope: WahaWebhookEnvelope<WahaMessagePayload> = { id: randomUUID(), event: 'message', timestamp: NOW,
      session, metadata: { brandId: 'test' }, payload: { id: 'message_' + ++serial, from: phone(n) + '@c.us',
        to: '201999999999@c.us', type: 'chat', body, timestamp: clock / 1000, ...patch } };
    const result = await save(envelope, { sanadGate: async () => gate });
    assert.ok(result.saved && !result.duplicate && result.sanad?.workId);
    return { result, envelope, work: db.collection('sanad_gateway_work').doc(result.sanad.workId) };
  }
  const run = (n: number) => processConversation(deps, id(n));
  /** The intake reads the mirrored stage: past the offer «امسح بياناتي» is a barrier at once. */
  const subscribed = (n: number) => gateway(n).update({ 'sanad.stage': 'active' });
  const dispatch = async (n: number) => {
    const sentAtMs = ++clock;
    const result = await dispatchSanadOutbox({ db, env, now: () => sentAtMs, sleep: async () => {},
      runtimeFresh: async () => deps.runtime,
      claimSlot: async () => { throw new Error('dry dispatch must not claim'); },
      recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
      send: async () => { throw new Error('dry dispatch must not send'); } }, { gatewayConversationId: id(n) });
    assert(result.dryRun > 0);
    assert.equal((await conversation(n).get()).data()!.state.processingNotice.sentAtMs, sentAtMs);
  };
  try {
    await db.collection('gateway_sessions').doc(session).set({ brandId: 'test', status: 'WORKING' });
    const sessionRef = db.collection('sanad_gateway_sessions').doc(session);
    await sessionRef.set({ mode: 'transfer_only' });
    // (1) Greeting commits routing, mirror, work completion and exactly one fenced reply.
    const first = await inbound(1, 'السلام عليكم'); await run(1);
    assert.equal((await conversation(1).get()).data()!.state.stage, 'routing');
    assert.equal((await first.work.get()).data()!.status, 'done');
    assert.deepEqual((await outbox(1)).map(d => [d.text, d.status, d.ownerSeq]), [[copy.ROUTING_QUESTION, 'queued', 1]]);
    assert.equal((await gateway(1).get()).data()!.sanad.convId, conversation(1).id);
    assert.equal((await gateway(1).get()).data()!.sanad.stage, 'routing');
    // (2) Saved turns are processed in inbound order, despite opaque work IDs.
    await inbound(1, '1'); await inbound(1, 'كمل'); await inbound(1, 'موافق'); await run(1);
    assert.deepEqual((await outbox(1)).map(d => d.text), [copy.ROUTING_QUESTION, copy.ASK_JOB_SEARCH, copy.CONSENT_NOTICE, copy.CONSENT_NOTICE]);
    assert.equal((await conversation(1).get()).data()!.state.consent, null, 'queued consent cannot authorize CV processing');
    await dispatch(1); await inbound(1, 'موافق'); await run(1);
    assert.equal((await conversation(1).get()).data()!.state.stage, 'awaiting_cv');
    assert.equal((await outbox(1)).at(-1)!.text, copy.ASK_CV);
    // The send queue learns from each reply which step it left them in and which question it ends with (funnel/open-ask.ts).
    assert.deepEqual((await db.collection('sanad_outbox').where('gatewayConversationId', '==', id(1)).orderBy('createdAtMs').get()).docs.map(d => [d.data().stage, d.data().ask?.topic]),
      [['routing', 'start'], ['job_search', 'search'], ['consent', 'consent'], ['consent', 'consent'], ['awaiting_cv', 'work']]);
    // (3) PDF bytes go only to the private store, with a committed message pointer.
    const pdf = await inbound(1, '', { type: 'document', hasMedia: true,
      media: { mimetype: 'application/pdf', filename: 'cv.pdf' } });
    await run(1); assert.equal(fetches, 1);
    const message = (await db.collection('gateway_messages').doc(pdf.result.messageDocId).get()).data()!;
    assert.ok(message.sanadFileId); assert.equal(message.mediaPending, undefined); assert.equal(message.content.mediaUrl, undefined);
    const file = (await db.doc(`sanad_files/${message.sanadFileId}`).get()).data()!;
    assert.ok(blobStore.contents.has(file.objectKey)); assert.equal((await conversation(1).get()).data()!.state.stage, 'card');
    const workerSource = readFileSync('src/lib/sanad/gateway/worker.ts', 'utf8');
    assert.ok(!workerSource.includes('downloadWahaMediaToR2') && !workerSource.includes("@/lib/r2"));
    // A replay that creates a new private copy must purge that copy on the duplicate path.
    const copies = blobStore.contents.size;
    await pdf.work.update({ status: 'pending' }); await run(1);
    assert.equal(blobStore.contents.size, copies);
    assert.equal((await db.doc(`sanad_files/${blobStore.calls.put.at(-1)!.key.split('/').at(-1)}`).get()).data()!.status, 'purged');
    // (4) A crash after save is recovered exactly once, including a duplicate webhook.
    const crash = await inbound(2, 'السلام عليكم');
    const duplicate = await save(crash.envelope, { sanadGate: async () => live });
    assert.ok(duplicate.saved && duplicate.duplicate && duplicate.sanadWorkId === crash.work.id);
    await run(2); await run(2); assert.equal((await outbox(2)).length, 1);
    // (5) A throwing provider is absorbed by the provider ladder and the engine's outage handling: the turn commits
    // once (never discarded and retried forever), with one reply, and nothing is left pending.
    await inbound(3, 'بدوّر على شغل'); await inbound(3, 'كمل'); await run(3);
    await dispatch(3); await inbound(3, 'موافق'); await run(3);
    const retry = await inbound(3, 'أنا محاسب تكاليف خبرة خمس سنين في القاهرة وبعرف Excel وSAP وبدور على شغل');
    failLlm = true; await run(3);
    assert.equal(failLlm, false, 'the provider was called and threw once');
    assert.equal((await retry.work.get()).data()!.status, 'done');
    assert.equal((await retry.work.get()).data()!.attempts, 0);
    assert.equal((await outbox(3)).length, 4);
    await run(3); assert.equal((await outbox(3)).length, 4);
    // (6) Overlapping workers cannot process any of the three inbounds twice or reorder their replies.
    const race = [await inbound(4, 'بدور على شغل'), await inbound(4, 'كمل'), await inbound(4, 'موافق')];
    await Promise.all([run(4), run(4)]); await run(4);
    assert.deepEqual((await outbox(4)).map(d => d.text), [`${copy.HELLO}\n${copy.ASK_JOB_SEARCH}`, copy.CONSENT_NOTICE, copy.CONSENT_NOTICE]);
    assert.equal((await conversation(4).get()).data()!.state.consent, null);
    assert.equal((await conversation(4).collection('inbound').get()).size, 3);
    for (const item of race) assert.equal((await item.work.get()).data()!.status, 'done');
    await dispatch(4); await inbound(4, 'موافق'); await run(4);
    assert.equal((await conversation(4).get()).data()!.state.stage, 'awaiting_cv');
    assert.equal((await outbox(4)).at(-1)!.text, copy.ASK_CV);
    // (7) Engine handoff flips ownership once; its reassurance uses the new sequence.
    await inbound(5, 'السلام عليكم'); await run(5); await inbound(5, '2'); await run(5);
    const handed = (await gateway(5).get()).data()!.sanad;
    assert.equal(handed.owner, 'human'); assert.equal(handed.reason, 'handoff'); assert.equal(handed.detail, 'cv_request');
    assert.equal(handed.seq, 2); assert.equal(handed.handoff.status, 'pending');
    const handoffReply = (await outbox(5)).at(-1)!;
    assert.deepEqual([handoffReply.text, handoffReply.status, handoffReply.ownerSeq], [copy.HANDOFF_CV_ON_SHIFT, 'queued', 2]);
    // (8) STOP suppresses both sales channels before a worker runs, then queues confirmation.
    const stop = await inbound(4, 'STOP'); assert.equal(stop.result.sanad!.control, 'stop');
    const suppressed = (await gateway(4).get()).data()!;
    assert.equal(suppressed.optedOut, true); assert.equal(suppressed.campaignOptedOut, true);
    assert.ok(suppressed.sanad.stopRequestedAtMs);
    assert.equal((await db.doc(`broadcast_optouts/${phone(4)}`).get()).data()!.source, 'sanad_stop');
    assert.equal((await conversation(4).get()).data()!.state.stage, 'awaiting_cv');
    await run(4); assert.equal((await conversation(4).get()).data()!.state.stage, 'stopped');
    assert.deepEqual((await outbox(4)).slice(-1).map(d => [d.text, d.status]), [[copy.STOPPED, 'queued']]);
    // They come back: Sanad may send again, campaigns may not, and nothing from before the STOP is ever sent.
    const stoppedAt = (await gateway(4).get()).data()!.sanad.stopInboundAtMs;
    await inbound(4, 'شكرا'); await run(4); assert.equal((await gateway(4).get()).data()!.optedOut, true);
    await inbound(4, 'لا انا اتلغبطت'); await run(4);
    const back = (await gateway(4).get()).data()!;
    assert.equal(back.optedOut, false); assert.equal(back.campaignOptedOut, true); assert.equal(back.sanad.stopped, false); assert.equal(back.sanad.stage, 'awaiting_cv');
    assert.equal(back.sanad.stopRequestedAtMs, undefined); assert.equal(back.sanad.stopInboundAtMs, undefined); assert.equal(back.sanad.lastStopAtMs, stoppedAt);
    assert.equal((await db.doc(`broadcast_optouts/${phone(4)}`).get()).data()!.source, 'sanad_stop');
    assert.equal((await outbox(4)).at(-1)!.text, copy.BACK_AFTER_STOP + '\n\n' + copy.ASK_CV);
    // A newer STOP, saved while the return was being read, wins.
    await inbound(4, 'وقف'); await run(4); await inbound(4, 'كمل'); const again = await inbound(4, 'وقف'); await run(4);
    const last = (await gateway(4).get()).data()!; assert.equal(last.optedOut, true); assert.equal(last.sanad.stage, 'stopped'); assert.ok(last.sanad.stopInboundAtMs); assert.equal((await again.work.get()).data()!.status, 'done');
    // «كمّل» written before that STOP and delivered late starts nothing; one written after it does.
    const stopSec = Math.floor(last.sanad.stopInboundAtMs / 1000); await inbound(4, 'كمل', { timestamp: stopSec - 5 }); await run(4);
    assert.equal((await conversation(4).get()).data()!.state.stage, 'stopped'); assert.equal((await gateway(4).get()).data()!.sanad.stage, 'stopped'); assert.equal((await gateway(4).get()).data()!.optedOut, true);
    await inbound(4, 'STOP', { timestamp: stopSec - 9 }); assert.equal((await gateway(4).get()).data()!.sanad.stopInboundAtMs, last.sanad.stopInboundAtMs, 'the latest STOP counts, whatever arrives after it'); await run(4);
    await inbound(4, 'كمل'); await run(4); assert.equal((await gateway(4).get()).data()!.optedOut, false); await inbound(4, 'وقف'); await run(4);
    // (9) Human-owned protected erasure revokes files in the save transaction and confirms while still human.
    const before = (await conversation(1).get()).data()!;
    await gateway(1).set({ sanad: flipToHuman((await gateway(1).get()).data()!.sanad,
      { reason: 'human_reply', decidedBy: 'moderator', nowMs: ++clock }) }, { merge: true });
    const erase = await inbound(1, 'امسح بياناتي');
    assert.equal(erase.result.sanad!.owned, false); assert.equal(erase.result.sanad!.control, 'erasure');
    assert.equal((await db.doc(`sanad_file_subjects/${before.subjectId}`).get()).data()!.revoked, true);
    assert.equal(await readFileForSubject({ db, store: blobStore }, message.sanadFileId, before.subjectId), null);
    await run(1); const erased = (await conversation(1).get()).data()!;
    assert.equal(erased.state.stage, 'erased'); assert.equal(erased.state.owner, 'human'); assert.notEqual(erased.subjectId, before.subjectId);
    assert.equal((await gateway(1).get()).data()!.sanad.owner, 'human');
    assert.deepEqual((await outbox(1)).slice(-1).map(d => [d.text, d.status]), [[copy.ERASED, 'queued']]);
    // (10) A real dashboard reply takes over before the pending inbound runs; sync is silent.
    await inbound(6, 'السلام عليكم'); await run(6); const waiting = await inbound(6, '1');
    const { assignConversation } = await import('../whatsapp/assign');
    await outbound({ session, brandId: 'test', conversationId: id(6), customerPhone: phone(6), text: 'رد الفريق',
      providerMessageId: 'out-' + randomUUID(), sentBy: 'moderator-test' },
    { db, assignConversation, supersedeGatewaySuggestions: async () => {} });
    await run(6); const human = (await conversation(6).get()).data()!.state;
    assert.equal(human.owner, 'human'); assert.equal(human.handoff.reason, 'moderator'); assert.equal(human.handoff.resumeStage, 'routing');
    assert.equal((await outbox(6)).length, 1); assert.equal((await waiting.work.get()).data()!.status, 'done');
    // (11) Stale work is skipped atomically with a send-denied takeover.
    const stale = await inbound(7, 'السلام عليكم'); await stale.work.update({ atMs: clock - 6 * 3600_000 - 1 });
    await run(7); assert.equal((await stale.work.get()).data()!.status, 'skipped');
    assert.equal((await stale.work.get()).data()!.reason, 'stale');
    assert.equal((await gateway(7).get()).data()!.sanad.reason, 'send_denied');
    assert.equal((await gateway(7).get()).data()!.sanad.owner, 'human'); assert.equal((await outbox(7)).length, 0);
    // Commit-time takeover race: a reply computed before a human reply is cancelled, never flips ownership back.
    const ref = conversation(2), doc = (await ref.get()).data()!;
    assert.equal((await acquireLease(db, ref.id, 'test-owner', ++clock)).ok, true);
    await gateway(2).set({ sanad: flipToHuman((await gateway(2).get()).data()!.sanad,
      { reason: 'human_reply', decidedBy: 'moderator', nowMs: clock }) }, { merge: true });
    await commitTurn(db, { convId: ref.id, owner: 'test-owner', nowMs: clock, state: doc.state, transcript: [], inboundId: 'race-at-commit',
      consents: [], handoff: null, events: [], rotateSubject: false, replies: [{ kind: 'text', text: 'obsolete reply' }],
      gateway: { gatewayConversationId: id(2), session, workId: null, messageDocId: null, storedFileId: null } });
    assert.deepEqual((await outbox(2)).slice(-1).map(d => [d.status, d.reason, d.ownerSeq]), [['cancelled', 'not_owner', 2]]);
    await releaseLease(db, ref.id, 'test-owner');
    // Busy turns and failed blob puts clean up uploads and leave the item retryable.
    await inbound(8, 'السلام عليكم'); await run(8);
    const busy = await inbound(8, '', { type: 'document', hasMedia: true, media: { mimetype: 'application/pdf' } });
    assert.equal((await acquireLease(db, conversation(8).id, 'held', ++clock)).ok, true);
    const beforeBusy = blobStore.contents.size;
    await run(8); assert.equal((await busy.work.get()).data()!.status, 'pending');
    assert.equal(blobStore.contents.size, beforeBusy); await releaseLease(db, conversation(8).id, 'held');
    await processConversation({ ...deps, blobStore: { ...blobStore, async put(key, bytes, mime) {
      await blobStore.put(key, bytes, mime); throw new Error('upload failed after persistence');
    } } }, id(8));
    assert.equal((await busy.work.get()).data()!.attempts, 1);
    assert.equal(blobStore.contents.size, beforeBusy);
    assert.equal((await db.doc(`sanad_files/${blobStore.calls.put.at(-1)!.key.split('/').at(-1)}`).get()).data()!.status, 'purged');
    clock = (await busy.work.get()).data()!.nextAttemptAt;
    await run(8); assert.equal((await busy.work.get()).data()!.status, 'done');
    // Same-second input is ordered by the save transaction, even when hash order is the opposite.
    const sameAt = Math.floor(NOW / 1000);
    const greeting = await inbound(9, 'السلام عليكم', { timestamp: sameAt });
    const choice = await inbound(9, '1', { timestamp: sameAt });
    await greeting.work.update({ inboundId: 'same-second-z' });
    await choice.work.update({ inboundId: 'same-second-a' });
    await run(9);
    assert.equal((await conversation(9).get()).data()!.state.stage, 'job_search');
    assert.deepEqual((await outbox(9)).map(d => d.text), [copy.ROUTING_QUESTION, copy.ASK_JOB_SEARCH]);
    await inbound(9, 'أنا محاسب'); await run(9);
    assert.ok((await outbox(9)).some(d => d.text.includes(copy.SEARCH_PRIVACY)));
    assert.equal((await gateway(9).get()).data()!.sanad.searchNoticeAtMs, null, 'the one-line note never turns «مش موافق» into an erasure');
    // A customer who got the older notice was promised exactly that: «مش موافق» still erases.
    await conversation(9).update({ 'state.jobSearch.noticeAtMs': clock }); await gateway(9).update({ 'sanad.searchNoticeAtMs': clock });
    const objection = await inbound(9, 'مش موافق');
    assert.equal((await objection.work.get()).data()!.control, 'erasure');
    assert.ok((await gateway(9).get()).data()!.sanad.erasureRequestedAtMs);
    await run(9);
    const withdrawn = (await conversation(9).get()).data()!;
    assert.equal(withdrawn.state.stage, 'erased');
    assert.ok(withdrawn.purge?.dueAtMs);
    assert.equal((await gateway(9).get()).data()!.sanad.searchNoticeAtMs, null);
    // #142: before the subscription the intake writes no barrier; the engine asks, and the answer erases for good.
    await inbound(72, 'بدور على شغل'); await run(72);
    const beforeAsking = (await conversation(72).get()).data()!;
    const copied = await inbound(72, 'امسح بياناتي'); assert.equal(copied.result.sanad!.control, null); await run(72);
    assert.equal((await outbox(72)).at(-1)!.text, copy.CONFIRM_ERASURE); assert.equal((await gateway(72).get()).data()!.sanad.erasureRequestedAtMs ?? null, null);
    // No receipt for the question: «1» is asked about once more, and then it counts.
    await inbound(72, '1'); await run(72); assert.equal((await outbox(72)).at(-1)!.text, copy.CONFIRM_ERASURE_AGAIN);
    await inbound(72, '1'); await run(72);
    const agreed = (await conversation(72).get()).data()!;
    assert.equal(agreed.state.stage, 'erased'); assert.ok(agreed.purge?.dueAtMs); assert.ok(agreed.revokedSubjects.includes(beforeAsking.subjectId));
    assert.ok((await gateway(72).get()).data()!.sanad.erasureRequestedAtMs);
    // A queued CV from a revoked subject never fetches media or retries; erasure still rotates and schedules purge.
    await inbound(10, 'بدور على شغل'); await inbound(10, 'كمل'); await run(10); await dispatch(10);
    await inbound(10, 'موافق'); await run(10);
    const beforeErasure = (await conversation(10).get()).data()!;
    const waitingCv = await inbound(10, '', { type: 'document', hasMedia: true, media: { mimetype: 'application/pdf' } });
    await subscribed(10); const barrier = await inbound(10, 'امسح بياناتي');
    assert.equal((await db.doc(`sanad_file_subjects/${beforeErasure.subjectId}`).get()).data()!.revoked, true);
    const beforeFetches = fetches, beforePuts = blobStore.calls.put.length;
    await run(10);
    const skippedCv = (await waitingCv.work.get()).data()!;
    assert.equal(skippedCv.status, 'skipped'); assert.equal(skippedCv.reason, 'erased'); assert.equal(skippedCv.attempts, 0);
    assert.equal(fetches, beforeFetches); assert.equal(blobStore.calls.put.length, beforePuts);
    assert.equal((await barrier.work.get()).data()!.status, 'done');
    const afterErasure = (await conversation(10).get()).data()!;
    assert.equal(afterErasure.state.stage, 'erased'); assert.ok(afterErasure.purge);
    assert.ok(afterErasure.revokedSubjects.includes(beforeErasure.subjectId));
    // STOP and erasure bypass the six-hour stale limit, including control captions.
    for (const [n, body, stage] of [[11, 'STOP', 'stopped'], [12, 'امسح بياناتي', 'erased']] as const) {
      await inbound(n, 'السلام عليكم'); await run(n); await subscribed(n);
      const control = await inbound(n, body, { type: 'image', hasMedia: true, media: { mimetype: 'image/png' } });
      await control.work.update({ atMs: clock - 7 * 3600_000 });
      const beforeControlFetches: number = fetches;
      await run(n);
      assert.equal((await control.work.get()).data()!.status, 'done');
      assert.equal((await conversation(n).get()).data()!.state.stage, stage);
      assert.equal(fetches, beforeControlFetches);
    }
    // Off or missing session mode leaves ordinary work pending while controls are processed in order.
    for (const [n, mode] of [[13, 'off'], [14, null]] as const) {
      await sessionRef.set({ mode: 'transfer_only' });
      await inbound(n, 'السلام عليكم'); await run(n);
      const ordinary = await inbound(n, '1');
      const stop = await inbound(n, 'STOP');
      if (mode === null) await sessionRef.delete(); else await sessionRef.set({ mode });
      await run(n);
      assert.equal((await ordinary.work.get()).data()!.status, 'pending');
      assert.equal((await stop.work.get()).data()!.status, 'done');
      assert.equal((await conversation(n).get()).data()!.state.stage, 'stopped');
      const erasure = await inbound(n, 'امسح بياناتي'); await run(n);
      assert.equal((await erasure.work.get()).data()!.status, 'done');
      assert.equal((await conversation(n).get()).data()!.state.stage, 'erased');
      assert.equal((await ordinary.work.get()).data()!.status, 'pending');
    }
    await sessionRef.set({ mode: 'live' });
    // Campaign 2026-12-23: a Word CV goes the PDF's way from the webhook to the card.
    await inbound(27, 'بدور على شغل'); await inbound(27, 'كمل'); await run(27); await dispatch(27);
    await inbound(27, 'موافق'); await run(27);
    const word = await inbound(27, 'cv.docx', { type: 'document', hasMedia: true, media: { mimetype: DOCX_MIME, filename: 'cv.docx' } });
    assert.equal((await word.work.get()).data()!.kind, 'pdf'); await run(27);
    assert.equal((await word.work.get()).data()!.status, 'done');
    assert.equal((await conversation(27).get()).data()!.state.stage, 'card');
    const wordId = (await db.collection('gateway_messages').doc(word.result.messageDocId).get()).data()!.sanadFileId;
    assert.equal((await db.doc(`sanad_files/${wordId}`).get()).data()!.contentType, DOCX_MIME, 'staff open it as a Word file');
    // Unavailable media increments only retry progress and blocks later input until retry exhaustion.
    await inbound(15, 'بدور على شغل'); await inbound(15, 'كمل'); await run(15); await dispatch(15);
    await inbound(15, 'موافق'); await run(15);
    const unavailable = await inbound(15, '', { type: 'document', hasMedia: true, media: { mimetype: 'application/pdf' } });
    const later = await inbound(15, 'تمام');
    const unavailableDeps = { ...deps, fetchMedia: async () => null };
    const beforeUnavailable = (await outbox(15)).length;
    for (let attempts = 1; attempts <= 3; attempts++) {
      await processConversation(unavailableDeps, id(15));
      const work = (await unavailable.work.get()).data()!;
      assert.equal(work.status, 'pending'); assert.equal(work.attempts, attempts); assert.equal(work.lastError, 'MediaUnavailable');
      assert.equal((await later.work.get()).data()!.status, 'pending');
      assert.equal((await outbox(15)).length, beforeUnavailable);
      clock = work.nextAttemptAt;
    }
    await processConversation(unavailableDeps, id(15));
    assert.equal((await unavailable.work.get()).data()!.status, 'done');
    assert.equal((await later.work.get()).data()!.status, 'done');
    await scenario('persistent non-media failure backs off, preserves order and hands off after five attempts with one staff alert', async () => {
      await inbound(19, 'السلام عليكم'); await run(19);
      const broken = await inbound(19, '1');
      await db.collection('gateway_messages').doc(broken.result.messageDocId).delete();
      const following = await inbound(19, 'موافق');
      const ownerSeq = (await gateway(19).get()).data()!.sanad.seq;
      const delays = [30_000, 120_000, 600_000, 1_800_000];
      for (let attempts = 1; attempts <= 5; attempts++) {
        // Overlapping failures must neither consume another attempt during backoff nor alert twice.
        await Promise.all([run(19), run(19)]);
        const work = (await broken.work.get()).data()!;
        assert.equal(work.attempts, attempts);
        assert.equal(work.lastError, 'Error');
        if (attempts === 5) {
          assert.equal(work.status, 'skipped'); assert.equal(work.reason, 'worker_failed');
          assert.equal(work.nextAttemptAt, undefined);
          break;
        }
        assert.equal(work.status, 'pending');
        assert.equal(work.nextAttemptAt - work.updatedAtMs, delays[attempts - 1]);
        const beforeRetry = clock;
        clock = work.nextAttemptAt - 2;
        await run(19);
        assert.equal((await broken.work.get()).data()!.attempts, attempts);
        assert.equal((await following.work.get()).data()!.status, 'pending');
        assert.equal((await conversation(19).get()).data()!.state.stage, 'routing');
        assert.equal((await gateway(19).get()).data()!.sanad.owner, 'sanad');
        assert.equal((await gateway(19).collection('notes').get()).size, 0);
        assert.ok(clock >= beforeRetry);
        clock = work.nextAttemptAt;
      }
      const handed = (await gateway(19).get()).data()!;
      assert.equal(handed.sanad.owner, 'human'); assert.equal(handed.sanad.reason, 'worker_failed');
      assert.equal(handed.sanad.seq, ownerSeq + 1);
      assert.equal(handed.escalated, true); assert.equal(handed.escalationReason, 'sanad:worker_failed');
      assert.deepEqual((await outbox(19)).map(r => [r.status, r.reason]), [['cancelled', 'worker_failed']]);
      const notes = await gateway(19).collection('notes').get();
      assert.equal(notes.size, 1); assert.equal(notes.docs[0].data().createdBy, 'sanad-system');
      await Promise.all([run(19), run(19)]);
      assert.equal((await broken.work.get()).data()!.attempts, 5);
      assert.equal((await gateway(19).collection('notes').get()).size, 1);
      assert.equal((await gateway(19).get()).data()!.sanad.seq, ownerSeq + 1);
    });
    await scenario('stale ordinary work expires before missing message or gateway input is loaded', async () => {
      await inbound(20, 'السلام عليكم'); await run(20);
      const staleMissing = await inbound(20, '1');
      await staleMissing.work.update({ atMs: clock - 7 * 3600_000 });
      await db.collection('gateway_messages').doc(staleMissing.result.messageDocId).delete();
      await run(20);
      const expired = (await staleMissing.work.get()).data()!;
      assert.equal(expired.status, 'skipped'); assert.equal(expired.reason, 'stale'); assert.equal(expired.attempts, 0);
      assert.equal((await gateway(20).get()).data()!.sanad.reason, 'send_denied');
      assert.deepEqual((await outbox(20)).map(r => [r.status, r.reason]), [['cancelled', 'send_denied']]);
      const noGateway = await inbound(24, 'السلام عليكم');
      await noGateway.work.update({ atMs: clock - 7 * 3600_000 });
      await gateway(24).delete();
      await run(24);
      assert.equal((await noGateway.work.get()).data()!.status, 'skipped');
      assert.equal((await noGateway.work.get()).data()!.attempts, 0);
      assert.equal((await gateway(24).get()).exists, false);
    });
    await scenario('erasure fence skips stale ordinary work without handing ownership to human', async () => {
      for (const [n, legacy] of [[27, false], [28, true]] as const) {
        await inbound(n, 'السلام عليكم'); await run(n);
        const stale = await inbound(n, '1');
        await stale.work.update({ atMs: clock - 7 * 3600_000,
          ...(legacy ? { control: FieldValue.delete(), seq: FieldValue.delete() } : {}) });
        if (!legacy) await db.collection('gateway_messages').doc(stale.result.messageDocId).delete();
        await subscribed(n); const erasure = await inbound(n, 'امسح بياناتي');
        const ownerBefore = (await gateway(n).get()).data()!.sanad;
        assert.equal(ownerBefore.owner, 'sanad');
        await run(n);
        const skipped = (await stale.work.get()).data()!;
        assert.equal(skipped.status, 'skipped'); assert.equal(skipped.reason, 'erased');
        assert.equal(skipped.attempts, 0);
        const ownerAfter = (await gateway(n).get()).data()!.sanad;
        assert.equal(ownerAfter.owner, 'sanad'); assert.equal(ownerAfter.reason, ownerBefore.reason);
        assert.equal(ownerAfter.seq, ownerBefore.seq);
        assert.equal((await erasure.work.get()).data()!.status, 'done');
        assert.equal((await conversation(n).get()).data()!.state.stage, 'erased');
        assert.equal((await conversation(n).get()).data()!.state.owner, 'sanad');
      }
    });
    await scenario('STOP erasure and disconnect remain retryable beyond five failures and six hours', async () => {
      const startClock = clock;
      for (const [n, body, kind] of [[21, 'STOP', 'stop'], [22, 'امسح بياناتي', 'erasure'],
        [23, 'افصل الإيميل', 'gmail_disconnect']] as const) {
        clock = startClock;
        await inbound(n, 'السلام عليكم'); await run(n); await subscribed(n);
        const pendingControl = await inbound(n, body);
        assert.equal((await pendingControl.work.get()).data()!.control, kind);
        await pendingControl.work.update({ atMs: clock - 7 * 3600_000 });
        const messageRef = db.collection('gateway_messages').doc(pendingControl.result.messageDocId);
        const message = (await messageRef.get()).data()!;
        await messageRef.delete();
        for (let attempts = 1; attempts <= 6; attempts++) {
          await run(n);
          const work = (await pendingControl.work.get()).data()!;
          assert.equal(work.status, 'pending'); assert.equal(work.attempts, attempts);
          assert.ok(work.nextAttemptAt > work.updatedAtMs);
          clock = work.nextAttemptAt;
        }
        assert.equal((await gateway(n).get()).data()!.sanad.owner, 'sanad');
        assert.equal((await gateway(n).collection('notes').get()).size, 0);
        await messageRef.set(message); await run(n);
        assert.equal((await pendingControl.work.get()).data()!.status, 'done');
      }
      clock = startClock;
    });
    await scenario('backoff blocks later ordinary work while allowing STOP through', async () => {
      await inbound(25, 'السلام عليكم'); await run(25);
      const broken = await inbound(25, '1');
      await db.collection('gateway_messages').doc(broken.result.messageDocId).delete();
      await run(25);
      const following = await inbound(25, 'موافق');
      const stop = await inbound(25, 'STOP');
      await run(25);
      assert.equal((await broken.work.get()).data()!.attempts, 1);
      assert.equal((await following.work.get()).data()!.status, 'pending');
      assert.equal((await stop.work.get()).data()!.status, 'done');
      assert.equal((await conversation(25).get()).data()!.state.stage, 'stopped');
    });
    await scenario('legacy work with missing input stays retryable when its control kind cannot be recovered', async () => {
      await inbound(26, 'السلام عليكم'); await run(26);
      const legacy = await inbound(26, 'STOP');
      await legacy.work.update({ control: FieldValue.delete(), attempts: 5, atMs: clock - 7 * 3600_000 });
      await db.collection('gateway_messages').doc(legacy.result.messageDocId).delete();
      await run(26);
      const work = (await legacy.work.get()).data()!;
      assert.equal(work.status, 'pending'); assert.equal(work.attempts, 6);
      assert.ok(work.nextAttemptAt > work.updatedAtMs);
      assert.equal((await gateway(26).get()).data()!.sanad.owner, 'sanad');
      assert.equal((await gateway(26).collection('notes').get()).size, 0);
    });
    for (const [name, n, humanOwned, routingOff] of [
      ['handed-off Gmail disconnect revokes the grant silently and remains idempotent', 16, true, false],
      ['routing-off Gmail disconnect revokes the grant silently and remains idempotent', 17, false, true],
      ['Sanad-owned Gmail disconnect revokes the grant and queues its confirmation', 18, false, false],
    ] as const) await scenario(name, async () => {
      await sessionRef.set({ mode: 'live' });
      await inbound(n, 'السلام عليكم'); await run(n);
      const google = await startFakeGoogle();
      try {
        const kek = fakeKek(), config = readGmailConfig({ ...env,
          SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET,
        }, { kek, endpoints: { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: `${google.url}/token`,
          revoke: `${google.url}/revoke`, gmail: google.url } });
        assert(config);
        const ownerId = conversation(n).id, sub = `synthetic-google-${n}`;
        const refresh = google.seedGrant({ sub });
        const token: GmailToken = { ownerId, kind: 'customer', subjectId: (await conversation(n).get()).data()!.subjectId,
          status: 'connected', email: 'synthetic@gmail.com', emailHash: sub, subHash: sub, scopes: [...SANAD_GMAIL_SCOPES],
          sealed: await sealSecret(kek, refresh, tokenAad('gmail_refresh', ownerId)), generation: 1,
          connectedAtMs: clock, updatedAtMs: clock, endedAtMs: null, reason: null };
        await db.doc(`${OAUTH.tokens}/${ownerId}`).set(token);
        if (humanOwned) await gateway(n).set({ sanad: flipToHuman((await gateway(n).get()).data()!.sanad,
          { reason: 'human_reply', decidedBy: 'moderator', nowMs: ++clock }) }, { merge: true });
        if (routingOff) await sessionRef.set({ mode: 'off' });
        const before = (await outbox(n)).length;
        const work = await inbound(n, 'افصل الإيميل', {}, routingOff ? OFF_GATE : live);
        assert.equal((await conversation(n).get()).data()?.gmailDisconnectPending, true);
        const workerDeps = { ...deps, gmail: config };
        await processConversation(workerDeps, id(n)); await processConversation(workerDeps, id(n));
        assert.equal((await conversation(n).get()).data()?.gmailDisconnectPending, false);
        assert.equal((await readGmailToken(db, ownerId))?.status, 'revoked');
        assert.equal((await readGmailToken(db, ownerId))?.sealed, null);
        assert.equal(google.grants.get(sub)?.revoked, true);
        assert.equal((await work.work.get()).data()!.status, 'done');
        const replies = (await outbox(n)).slice(before);
        assert.deepEqual(replies.map(r => r.text), humanOwned || routingOff ? [] : [GMAIL_DISCONNECTED]);
        assert.equal((await gateway(n).get()).data()!.sanad.owner, humanOwned ? 'human' : 'sanad');
        const repeat = await inbound(n, 'disconnect gmail', {}, routingOff ? OFF_GATE : live);
        await processConversation(workerDeps, id(n));
        assert.equal((await repeat.work.get()).data()!.status, 'done');
        assert.equal(google.requests.filter(r => r.path === '/revoke').length, 1);
        assert.equal(google.sentRaw.length, 0);
        if (humanOwned || routingOff) assert.equal((await outbox(n)).length, before);
      } finally { await google.close(); }
    });
    await scenario('the style of the chat is drawn where a customer really comes in: the saved first message (#171)', async () => {
      const share = (value: number) => db.doc('sanad_config/chat').set({ share: value });
      const style = async (n: number) => (await conversation(n).get()).data()!.state.style;
      await sessionRef.set({ mode: 'transfer_only' });
      await inbound(8001, 'السلام عليكم'); await run(8001);
      assert.equal(await style(8001), undefined, 'no switch: nobody is in the comparison');
      await share(1);
      await inbound(8002, 'السلام عليكم');
      assert.equal(await style(8002), 'guided', 'the gateway opens the conversation before the worker does');
      await run(8002);
      assert.match((await outbox(8002)).at(-1)!.text, /اكتبلي 3 حاجات في رسالة واحدة/);
      const { DEFAULT_SANAD_PLANS } = await import('../sanad/plans/types');
      await db.doc('sanad_config/plans').set({ ...DEFAULT_SANAD_PLANS, plans: [
        { id: 'sanad_accounting_trial', track: 'accounting', labelAr: 'تجربة', priceEgp: 250, durationDays: 7, returning: false, active: true, trial: { jobs: 7, maxExtensions: 1 } },
        { id: 'sanad_accounting_month', track: 'accounting', labelAr: 'شهر', priceEgp: 900, durationDays: 30, returning: false, active: true }],
      paymentMethods: [{ id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: 'حوّل {amount} على 01000000001' }] });
      // The whole way to the consent, through the saved messages, the worker and the delivery: not the engine alone.
      for (let i = 0; i < 3; i++) {
        await db.doc(`sanad_vacancies/guided_${i}`).set({ title: 'محاسب تكاليف', roleId: 'acc_cost', governorate: 'cairo', metro: 'greater_cairo', seniority: 'junior_1_3',
          earliestMs: NOW - (i + 1) * 3_600_000, lastSeenMs: NOW, eligible: true, eligibleEmail: true, eligibleKit: false, ambiguousIdentity: false, employerId: `guided_${i}`,
          employerNameKeys: [`guided company ${i}`], skills: ['excel'], nonEgypt: false, placeConflict: false, members: { [`guided_${i}`]: { disposition: 'email_auto' } },
          requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null, minYears: 1, maxYears: 5, certificates: [],
            preferredCertificates: [], residency: null, other: [], conflicts: [] } });
        await db.doc(`sanad_postings/guided_${i}`).set({ channel: 'email', disposition: 'email_auto', applyUrl: null, applyEmail: `hr${i}@synthetic.test`,
          employerName: `شركة تجريبية ${i}`, confidential: false, description: 'مطلوب محاسب تكاليف' });
      }
      const deliver = async (n: number) => {
        const sentAtMs = ++clock;
        await dispatchSanadOutbox({ db, env, now: () => sentAtMs, sleep: async () => {}, runtimeFresh: async () => deps.runtime, claimSlot: async () => { throw new Error('dry'); },
          recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {}, send: async () => { throw new Error('dry'); } }, { gatewayConversationId: id(n) });
      };
      const says = async (n: number, text: string) => { await deliver(n); await inbound(n, text); await run(n); return (await outbox(n)).at(-1)!.text; };
      assert.match(await says(8002, 'محاسب تكاليف، خبرة 3 سنين، القاهرة'), /لو صح، اكتب.? 1/);
      assert.match(await says(8002, '1'), /الوظيفة الأولى : 1️⃣ محاسب تكاليف/);
      assert.match(await says(8002, '1'), /«نبدأ»/);
      assert.match(await says(8002, 'نبدأ'), /الطريقة الأولى : 1️⃣/);
      const state = async () => (await conversation(8002).get()).data()!.state;
      assert.equal((await state()).consent, null);
      assert.match(await says(8002, '1'), /السؤال الأول: اسمك/);
      assert.ok((await state()).consent, 'the number answers the notice that was delivered');
      const events = (await db.collection('sanad_funnel_events').where('convId', '==', conversation(8002).id).get()).docs.map(d => d.data());
      assert.ok(events.length && events.every(event => event.chat === 'guided'), 'the comparison counts them');
      await inbound(8001, 'محاسب'); await run(8001);
      assert.equal(await style(8001), undefined, 'a chat that is open keeps its style');
      await share(0);
      await inbound(8003, 'السلام عليكم'); await run(8003);
      assert.equal(await style(8003), 'classic');
      assert.equal((await outbox(8003)).at(-1)!.text, copy.ROUTING_QUESTION);
      for (const doc of ['chat', 'plans']) await db.doc(`sanad_config/${doc}`).delete();
      for (let i = 0; i < 3; i++) { await db.doc(`sanad_vacancies/guided_${i}`).delete(); await db.doc(`sanad_postings/guided_${i}`).delete(); }
    });
    await scenario('pending selection reaches old eligible work past 100 ineligible/recent rows', async () => {
      const { pendingGatewayConversations } = await import('../sanad/gateway/pending');
      await sessionRef.set({ mode: 'transfer_only' });
      const target = await inbound(9000, 'السلام عليكم');
      await target.work.update({ createdAtMs: clock - 60_000, atMs: clock - 60_000 });
      const work = db.collection('sanad_gateway_work'), batch = db.batch();
      for (let n = 0; n < 330; n++) batch.set(work.doc(`fairness_${n}`), {
        status: 'pending', session: n < 110 ? 'unconfigured' : session,
        gatewayConversationId: `ineligible_${n}`, createdAtMs: n < 220 ? clock - 100_000 : clock,
        ...(n >= 110 && n < 220 ? { nextAttemptAt: clock + 60_000 } : {}),
      });
      for (const suffix of ['b', 'a']) batch.set(work.doc(`fairness_tie_${suffix}`), { status: 'pending', session,
        gatewayConversationId: `tie_${suffix}`, createdAtMs: clock - 50_000 });
      await batch.commit();
      for (let tick = 0; tick < 2; tick++) {
        const selected = await pendingGatewayConversations(db, new Set([session]), clock);
        assert.equal(selected.groups.has('ineligible_0'), false, 'unconfigured sessions are filtered before the limit');
        assert.equal(selected.groups.get('ineligible_110'), true, 'future retries remain held');
        assert.equal(selected.groups.get('ineligible_220'), true, 'recent conversations remain held');
        const eligible = [...selected.groups].filter(([, held]) => !held).map(([id]) => id);
        assert(eligible.indexOf('tie_a') < eligible.indexOf('tie_b'), 'equal timestamps use document order');
        if (tick === 0) {
          assert.equal(selected.groups.get(id(9000)), false, 'pagination reaches the old eligible conversation');
          assert(eligible.indexOf(id(9000)) < eligible.indexOf('tie_a'), 'oldest eligible work is first');
        }
        for (const conversationId of eligible) if (conversationId === id(9000)) await processConversation(deps, conversationId);
        assert.equal((await target.work.get()).data()!.status, 'done');
        assert.equal((await outbox(9000)).length, 1, 'repeated ticks process the conversation only once');
      }
    });
    await scenario('a message that arrives during a turn is read by the same run, not by the next tick', async () => {
      await inbound(9100, 'السلام عليكم'); await run(9100); await inbound(9100, '', { type: 'document', hasMedia: true, media: { mimetype: 'application/pdf', filename: 'cv.pdf' } });
      const during: Awaited<ReturnType<typeof inbound>>[] = [];
      await processConversation({ ...deps, fetchMedia: async input => {
        if (!during.length) { during.push(await inbound(9100, 'محاسب في القاهرة')); await run(9100); }
        return deps.fetchMedia(input);
      } }, id(9100));
      assert.equal(during.length, 1); assert.equal((await during[0].work.get()).data()!.status, 'done');
    });
    await scenario('several quick messages: the newest one\'s own worker reads them all together', async () => {
      const one = await inbound(9200, 'السلام عليكم'), two = await inbound(9200, 'بدوّر على شغل'), status = async (x: typeof one) => (await x.work.get()).data()!.status;
      const worker = () => processConversation(deps, id(9200), { debounceMs: 1500 });
      await one.work.update({ createdAtMs: clock - 2000 }); await two.work.update({ createdAtMs: clock - 100 });
      await worker(); assert.deepEqual([await status(one), await status(two)], ['pending', 'pending'], 'the newest is still inside its own silence');
      // Its own worker, after that silence.
      await two.work.update({ createdAtMs: clock - 1500 }); await worker(); assert.deepEqual([await status(one), await status(two)], ['done', 'done']);
      // Someone who never stops writing is answered in the middle of it.
      const long = await inbound(9200, 'محاسب'), more = await inbound(9200, 'في القاهرة'); await long.work.update({ createdAtMs: clock - 12_500 }); await more.work.update({ createdAtMs: clock - 50 });
      await worker(); assert.equal(await status(long), 'done');
      // The tick asks for no silence.
      const last = await inbound(9200, 'شكرا'); await last.work.update({ createdAtMs: clock }); await run(9200); assert.equal(await status(last), 'done');
    });
    console.log('Passed gateway worker scenarios 1–11, commit-time takeover and private media');
  } finally {
    // This demo project is dedicated to sequential emulator suites, as in funnel-flow.
    for (const collection of await db.listCollections()) await db.recursiveDelete(collection);
    await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
