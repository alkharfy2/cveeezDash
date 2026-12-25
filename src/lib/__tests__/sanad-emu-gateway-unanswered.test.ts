import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import type { WahaMessagePayload } from '../types/gateway';

// Campaign 2026-12-22: customers who wrote while staff held the chat, or whose reply never left, waited forever.
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped unanswered: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: 'demo-sanad' }), db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  const session = `waiting-${randomUUID().slice(0, 8)}`, MIN = 60_000, HOUR = 60 * MIN;
  process.env.SANAD_ID_PEPPER = 'gateway-unanswered-test-only-'.repeat(3);
  const env = { NODE_ENV: 'production', SANAD_ENABLED: 'true', SANAD_DRY_RUN: 'false', SANAD_ID_PEPPER: process.env.SANAD_ID_PEPPER, SANAD_GATEWAY_SESSIONS: session };
  const { saveGatewayInboundMessage: save, saveGatewayOutboundMessage: outbound } = await import('../gateway/save');
  const { processGatewayConversation } = await import('../sanad/gateway/worker');
  const { answerWaitingCustomers } = await import('../sanad/gateway/unanswered');
  const { requestPiece } = await import('../sanad/gateway/pieces');
  const { performGatewayAction } = await import('../sanad/gateway/actions');
  const { dispatchSanadOutbox } = await import('../sanad/gateway/dispatch');
  const { flipToHuman } = await import('../sanad/gateway/ownership');
  const { conversationIdFor } = await import('../sanad/funnel/ids');
  const { memoryBlobStore } = await import('../sanad/storage/blob-store');
  const { buildGatewayConversationId } = await import('../gateway/normalize');
  const { assignConversation } = await import('../whatsapp/assign');
  const copy = await import('../sanad/funnel/copy');
  // 14:00 in Cairo today, so the night rule never depends on when the test runs.
  const NOON = Math.floor(Date.parse(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`) / 1000) * 1000;
  const runtime = { enabled: true, killed: false, dryRun: false }, blobStore = memoryBlobStore();
  let clock = NOON - 10 * HOUR, serial = 0;
  const phone = (n: number) => '201' + String(n).padStart(9, '0');
  const id = (n: number) => buildGatewayConversationId(session, phone(n));
  const gateway = (n: number) => db.collection('gateway_conversations').doc(id(n));
  const conversation = (n: number) => db.collection('sanad_conversations').doc(conversationIdFor('gateway', id(n), env));
  const outbox = async (n: number) => (await db.collection('sanad_outbox').where('gatewayConversationId', '==', id(n)).get()).docs
    .map(d => ({ ref: d.ref, ...d.data() }) as { ref: FirebaseFirestore.DocumentReference; text: string; status: string; reason?: string; createdAtMs: number; index: number; turnKey: string })
    .sort((a, b) => a.createdAtMs - b.createdAtMs || a.index - b.index);
  const texts = async (n: number) => (await outbox(n)).map(d => d.text);
  async function inbound(n: number, body: string, atMs = (clock += 5000), patch: Partial<WahaMessagePayload> = {}) {
    clock = Math.max(clock, atMs);
    const result = await save({ id: randomUUID(), event: 'message', timestamp: atMs, session, metadata: { brandId: 'test' },
      payload: { id: 'message_' + ++serial, from: phone(n) + '@c.us', to: '201999999999@c.us', type: 'chat', body, timestamp: Math.floor(atMs / 1000), ...patch } },
    { sanadGate: async () => ({ routing: 'live' as const, goLiveAtMs: NOON - 48 * HOUR }) });
    assert.ok(result.saved && !result.duplicate);
    return result;
  }
  const deps = { db, blobStore, env, runtime, search: null, llm: { providersFor: () => [], transcribersFor: () => [] } };
  const run = (n: number, nowMs = ++clock) => processGatewayConversation({ ...deps, nowMs: () => nowMs, fetchMedia: async () => null, moderatorActive: async () => true }, id(n));
  const pass = async (nowMs: number) => {
    await db.doc('sanad_digest_runs/waiting_customers').delete();
    return answerWaitingCustomers(deps, { nowMs, sessions: new Set([session]), budgetMs: 60_000 });
  };
  /** Our message on the test clock (the save stamps the real time). */
  async function say(n: number, text: string) {
    const providerMessageId = 'out-' + randomUUID();
    await outbound({ session, brandId: 'test', conversationId: id(n), customerPhone: phone(n), text, providerMessageId,
      sentBy: 'sanad-system', automated: true, privacy: 'sanad' }, { db, assignConversation, supersedeGatewaySuggestions: async () => {} });
    const at = Timestamp.fromMillis(clock += 5000);
    for (const d of (await db.collection('gateway_messages').where('providerMessageId', '==', providerMessageId).get()).docs) await d.ref.update({ timestamp: at });
    await gateway(n).update({ lastMessageAt: at });
  }
  /** The queued replies left, as the mirror records it. */
  async function delivered(n: number) {
    for (const reply of (await outbox(n)).filter(r => r.status === 'queued')) {
      await reply.ref.update({ status: 'sent' }); await say(n, reply.text);
    }
  }
  const setOwner = (n: number, patch: Record<string, unknown>) => gateway(n).set({ sanad: patch }, { merge: true });
  try {
    await db.doc('sanad_config/runtime').set({ dryRun: false });
    await db.collection('gateway_sessions').doc(session).set({ brandId: 'test', status: 'WORKING' });
    await db.collection('sanad_gateway_sessions').doc(session).set({ mode: 'live', goLiveAtMs: NOON - 48 * HOUR });

    // (1) Written while staff held the chat: no work exists. Once the chat is Sanad's again it is answered, exactly once.
    await inbound(1, 'السلام عليكم'); await run(1); await delivered(1);
    const mine = (await gateway(1).get()).data()!.sanad;
    await gateway(1).set({ sanad: flipToHuman(mine, { reason: 'send_denied', decidedBy: 'sanad', nowMs: clock }) }, { merge: true });
    await db.collection('sanad_conversations').doc(conversation(1).id).update({ 'state.owner': 'human' });
    const lost = await inbound(1, 'خدمة عملاء في الجيزة');
    assert.equal(lost.saved && !lost.duplicate && lost.sanad?.workId, null, 'no work while staff hold the chat');
    assert.equal(await pass(NOON), 0, 'a chat staff hold is not touched');
    await setOwner(1, { owner: 'sanad', reason: 'returned', decidedBy: 'sanad-auto-return', seq: 3 });
    await conversation(1).update({ 'state.owner': 'sanad' });
    const before = (await outbox(1)).length;
    assert.equal(await pass(clock + 2 * MIN), 0, 'an ordinary turn still has time to answer');
    assert.equal(await pass(NOON), 1);
    const queued = (await db.collection('sanad_gateway_work').where('gatewayConversationId', '==', id(1)).where('status', '==', 'pending').get()).docs;
    assert.equal(queued.length, 1); assert.equal(queued[0].data().replay, true);
    assert.equal(await pass(NOON), 0, 'one message is queued once');
    await run(1, NOON); // nine hours old: a replay is never «stale»
    assert.equal((await gateway(1).get()).data()!.sanad.owner, 'sanad');
    assert.ok((await outbox(1)).length > before, 'the waiting customer got an answer');
    assert.equal((await conversation(1).get()).data()!.state.jobSearch.field.track, 'customer_service');
    const answered = (await outbox(1)).length;
    assert.equal(await pass(NOON + HOUR), 0); await run(1, NOON + HOUR);
    assert.equal((await outbox(1)).length, answered, 'never answered twice');

    // (2) Read, but the reply was refused: ask again once, with an apology. A dropped duplicate or an ambiguous send is left alone.
    for (const [n, patch, asks] of [[2, { status: 'denied', reason: 'number_daily_cap_reached' }, true], [3, { status: 'cancelled', reason: 'duplicate_prompt' }, false],
      [4, { status: 'needs_review', reason: 'transport_ambiguous' }, false]] as const) {
      await inbound(n, 'السلام عليكم'); await run(n);
      for (const reply of await outbox(n)) await reply.ref.update(patch);
      assert.equal(await pass(NOON), asks ? 1 : 0, String(n));
      const added = (await texts(n)).slice(1);
      assert.deepEqual(added.map(t => t.startsWith(copy.LATE_REPLY + '\n')), asks ? [true] : [], String(n));
      for (const reply of await outbox(n)) if (reply.status === 'queued') await reply.ref.update({ status: 'denied', reason: 'number_daily_cap_reached' });
      assert.equal(await pass(NOON), 0, `once: ${n}`);
    }

    // (2b) The turn could not run (busy chat): the customer is not written off, the next pass reaches them.
    await inbound(30, 'السلام عليكم'); await run(30);
    for (const reply of await outbox(30)) await reply.ref.update({ status: 'denied', reason: 'number_daily_cap_reached' });
    await db.doc('sanad_digest_runs/waiting_customers').delete();
    assert.equal(await answerWaitingCustomers({ ...deps, turn: async () => ({ status: 'busy', convId: conversation(30).id }) },
      { nowMs: NOON, sessions: new Set([session]), budgetMs: 60_000 }), 0);
    assert.equal(await pass(NOON), 1); assert.equal((await texts(30)).length, 2);
    await (await outbox(30)).at(-1)!.ref.update({ status: 'denied', reason: 'number_daily_cap_reached' });
    assert.equal(await pass(NOON), 0);

    // (3) «هحوّلك لزميل» and nobody came: the returned chat gets the next question. Not after a staff reply.
    for (const [n, staff] of [[5, false], [6, true]] as const) {
      await inbound(n, 'السلام عليكم'); await run(n); await delivered(n);
      const sanad = (await gateway(n).get()).data()!.sanad;
      await say(n, copy.HANDOFF_GENERIC);
      await setOwner(n, { ...sanad, owner: 'sanad', reason: 'returned', decidedBy: 'sanad-auto-return', handoffOrigin: 'system', seq: sanad.seq + 2,
        ...(staff ? { lastStaffMessageAtMs: clock + 1000 } : {}) });
      assert.equal(await pass(NOON), staff ? 0 : 1, String(n));
      assert.equal((await texts(n)).filter(t => t.startsWith(copy.LATE_REPLY)).length, staff ? 0 : 1);
      assert.equal(await pass(NOON), 0);
    }

    // (4) Stopped, opted out, erased, or the middle of the night: nothing. Morning comes: answered.
    const barriers: [number, Record<string, unknown>, Record<string, unknown>][] = [[7, { stopped: true }, {}], [8, {}, { optedOut: true }],
      [9, { erasureInboundAtMs: NOON, erasureRequestedAtMs: NOON }, {}]];
    for (const [n, sanad, conv] of barriers) {
      await inbound(n, 'السلام عليكم'); await db.collection('sanad_gateway_work').where('gatewayConversationId', '==', id(n)).get()
        .then(s => Promise.all(s.docs.map(d => d.ref.delete())));
      await gateway(n).set({ ...conv, sanad }, { merge: true });
      assert.equal(await pass(NOON), 0, String(n)); assert.equal((await outbox(n)).length, 0);
    }
    const night = NOON + 13 * HOUR; // 03:00 in Cairo (summer or winter time: always before 08:00)
    await inbound(10, 'السلام عليكم', night - HOUR);
    for (const d of (await db.collection('sanad_gateway_work').where('gatewayConversationId', '==', id(10)).get()).docs) await d.ref.delete();
    assert.equal(await pass(night), 0); assert.equal(await pass(night + 8 * HOUR), 1);
    console.log('✓ waiting customers are answered once, never against a STOP, an erasure, staff or the night');

    // (5) Field and city sent as two messages are one request: one turn, one answer. A price question keeps its own.
    clock = NOON + 24 * HOUR;
    const first = await inbound(20, 'محتاج شغل خدمة عملاء'), second = await inbound(20, 'من الجيزة');
    await run(20);
    const one = (await conversation(20).get()).data()!;
    assert.equal(one.state.jobSearch.field.track, 'customer_service'); assert.equal(one.state.jobSearch.place.governorate, 'giza');
    assert.equal(new Set((await outbox(20)).map(d => d.turnKey)).size, 1);
    assert.equal((await conversation(20).collection('inbound').get()).size, 2);
    for (const r of [first, second]) assert.equal((await db.doc(`sanad_gateway_work/${r.saved && !r.duplicate && r.sanad!.workId}`).get()).data()!.status, 'done');
    await run(20); assert.equal(new Set((await outbox(20)).map(d => d.turnKey)).size, 1);
    await inbound(21, 'محتاج شغل خدمة عملاء'); await inbound(21, 'الاشتراك بكام'); await run(21);
    assert.equal(new Set((await outbox(21)).map(d => d.turnKey)).size, 2);
    for (const t of ['كول سنتر', 'من الجيزة', 'معنديش خبرة', 'خبرة ٣ سنين']) assert.ok(requestPiece(t), t);
    for (const t of ['موافق', 'لا', '1', 'بكام', 'في شغل في القاهرة؟', 'عايز اعمل سي في', 'السلام عليكم', 'وقف الرسايل', 'دفعت', 'كمّل']) assert.ok(!requestPiece(t), t);

    // (6) A question already answered by the customer's next message is dropped, the answer goes out.
    await inbound(22, 'محتاج شغل خدمة عملاء'); await run(22); const place = (await outbox(22)).at(-1)!;
    assert.ok(copy.isSearchPrompt(place.text), place.text);
    await inbound(22, 'الجيزة'); await run(22);
    const sent: string[] = [];
    await dispatchSanadOutbox({ db, env, now: () => clock + 1000, sleep: async () => {}, runtimeFresh: async () => runtime,
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
      send: async (_s, _a, text, beforeSend) => { if (!await beforeSend()) return { aborted: true }; sent.push(text); return 'provider-' + randomUUID(); },
    }, { gatewayConversationId: id(22) });
    assert.equal((await place.ref.get()).data()!.reason, 'prompt_superseded');
    assert.ok(sent.length >= 1 && !sent.includes(place.text), sent.join('|'));
    // (7) The guided chat (#171): each step says all it knows, so the newest one goes out alone; the greeting always goes, without the three questions they answered already (#174).
    await db.doc('sanad_config/chat').set({ share: 1 }); sent.length = 0;
    await inbound(230, 'السلام عليكم'); await run(230); await inbound(230, 'كول سنتر'); await run(230); await inbound(230, 'خبرة ٣ سنين'); await run(230); await inbound(230, 'الجيزة'); await run(230);
    const steps = (await outbox(230)).map(d => d.text); assert.equal(steps.length, 4, steps.join('\n---\n'));
    for (let i = 0; i < 4; i++) await dispatchSanadOutbox({ db, env, now: () => clock + 1000, sleep: async () => {}, runtimeFresh: async () => runtime,
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
      send: async (_s, _a, text, beforeSend) => { if (!await beforeSend()) return { aborted: true }; sent.push(text); return 'provider-' + randomUUID(); },
    }, { gatewayConversationId: id(230) });
    const hello = steps[0].slice(0, steps[0].indexOf('\n\nاكتبلي 3 حاجات')); assert.match(hello, /أنا سند/u); assert(hello.length < steps[0].length);
    assert.deepEqual(sent, [hello, steps[3]]); assert.match(sent[1], /هدوّرلك بالبيانات دي/u);
    await db.doc('sanad_config/chat').delete();
    console.log('✓ pieces of one request are read together and an answered question is not sent');

    // (7) «رجّع لسند»: the customer's waiting message is queued and answered, with no generic question before it.
    await inbound(23, 'السلام عليكم'); await run(23); await delivered(23);
    await gateway(23).set({ sanad: flipToHuman((await gateway(23).get()).data()!.sanad, { reason: 'human_reply', decidedBy: 'staff', nowMs: clock }) }, { merge: true });
    await conversation(23).update({ 'state.owner': 'human', 'state.handoff': { reason: 'moderator', atMs: clock, inboundId: null, resumeStage: 'routing' } });
    await inbound(23, 'خدمة عملاء في الجيزة'); const count = (await outbox(23)).length;
    const back = await performGatewayAction({ ...deps, runtimeFresh: async () => runtime }, { conversationId: id(23), action: 'return', uid: 'staff', role: 'admin', atMs: clock += 1000 });
    assert.equal(back.waitingQueued, true); assert.equal(back.queuedReplies, 0); assert.equal((await outbox(23)).length, count);
    await run(23);
    assert.equal((await conversation(23).get()).data()!.state.jobSearch.field.track, 'customer_service');
    assert.ok((await outbox(23)).length > count);
    console.log('✓ a manual return answers the waiting message');
  } finally { await db.terminate(); await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
