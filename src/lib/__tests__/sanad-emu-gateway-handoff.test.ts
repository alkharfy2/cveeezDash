import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import type { SanadHandoffDeps } from '../gateway/sanad-handoff';
import type { GatewayCampaign, GatewayCampaignRecipient } from '../types/gateway-campaigns';
import { SANAD_HANDOFF_SYNTHETIC_INBOUND } from '../sanad/gateway/handoff';
import { DEFAULT_STAGE_FOLLOW_UP } from '../whatsapp/stage-follow-up';
import { sanadLog } from '../sanad/redact';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', 'Skipped gateway handoff: FIRESTORE_EMULATOR_HOST not set'); return;
  }
  const app = initializeApp({ projectId: 'demo-sanad' });
  const db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  const { routeSanadHandoffs } = await import('../gateway/sanad-handoff');
  const { generateGatewaySuggestion, buildGatewayHistory } = await import('../gateway/gateway-ai');
  const { classifyConversationIfDue } = await import('../whatsapp/classify-conversation');
  const { buildCampaignAudience } = await import('../gateway/campaign-audience');
  const { buildFirstContactAudience } = await import('../gateway/campaign-first-contact');
  const { revalidateRecipient } = await import('../gateway/campaign-engine');
  const { runStageFollowUps } = await import('../whatsapp/stage-follow-up-run');
  const { transcribeAndStore } = await import('../transcribe-message');
  const prefix = 'et5_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const session = prefix + '_session', brand = prefix + '_brand', label = prefix;
  const paths = new Set<string>();
  const track = (path: string) => { paths.add(path); return db.doc(path); };
  const put = async (path: string, data: FirebaseFirestore.DocumentData) => { const ref = track(path); await ref.set(data); return ref; };
  let now = Date.now(), serial = 0, moderator = false, night = true;
  let salesCalls: Parameters<SanadHandoffDeps['salesAi']>[] = [];
  let assigned = 0;
  let runtime = { enabled: true, killed: false, dryRun: false };
  const deps: SanadHandoffDeps = { db, now: () => now, hasActiveHuman: async () => moderator,
    env: { SANAD_GATEWAY_SESSIONS: session }, runtimeFresh: async () => ({ ...runtime }),
    readSession: async () => ({ mode: 'live' }),
    isAiNightWindow: () => night,
    salesAi: async (...args) => {
      salesCalls.push(args);
      await put(`gateway_messages/${prefix}_${args[1]}`, { conversationId: args[0], sentBy: 'ai-gateway',
        timestamp: Timestamp.fromMillis(now + 1) });
    },
    assignGatewayConversation: async (id, brandId) => {
      assert.equal(brandId, brand); assigned++;
      await db.collection('gateway_conversations').doc(id).set({ assignedModerator: prefix + '_mod' }, { merge: true });
    } };
  async function seed(reason = 'cv_request', priority: 'normal' | 'high' = 'normal') {
    const id = prefix + '_' + ++serial, gatewayId = id + '_gateway', inboundId = 'in_' + serial;
    const handoffId = id + '_' + inboundId;
    const handoff = { reason, priority, atMs: now, status: 'pending' };
    const gateway = await put('gateway_conversations/' + gatewayId, { brandId: brand, channelNumberId: session,
      sanad: { owner: 'human', seq: 2, protected: true, convId: id, handoff, lastSendAtMs: now } });
    await put('sanad_conversations/' + id, { transport: 'gateway', gateway: { conversationId: gatewayId, session } });
    const event = await put('sanad_handoffs/' + handoffId, { ...handoff, inboundId, noteAr: 'سند — ملاحظة خاصة', convId: id, transport: 'gateway' });
    const note = track(`gateway_conversations/${gatewayId}/notes/sanad_${handoffId}`);
    return { id, gatewayId, gateway, event, note, handoffId, inboundId };
  }
  const run = (c: { gatewayId: string }, extra: Partial<SanadHandoffDeps> = {}) => routeSanadHandoffs({ gatewayConversationId: c.gatewayId }, { ...deps, ...extra });
  const lockRef = db.doc('cron_locks/stage-follow-up');
  const oldLock = (await lockRef.get()).data();
  try {
    moderator = true;
    const human = await seed(); await run(human); await run(human);
    assert.equal(assigned, 1);
    const humanData = (await human.gateway.get()).data()!;
    assert.equal(humanData.assignedModerator, prefix + '_mod');
    assert.equal(humanData.escalated, true); assert.equal(humanData.escalationReason, 'sanad:cv_request');
    assert.equal(humanData.sanad.handoff.status, 'routed'); assert.equal(humanData.sanad.handoff.route, 'moderator');
    assert.equal(humanData.sanad.seq, 2); assert.equal(humanData.sanad.protected, true);
    assert.equal(humanData.sanad.lastSendAtMs, now);
    assert.equal((await human.gateway.collection('notes').get()).size, 1);
    const originalNote = (await human.note.get()).data()!;
    assert.equal(originalNote.createdBy, 'sanad-system'); assert.equal(originalNote.createdByName, 'سند');
    assert.equal(originalNote.text, 'سند — ملاحظة خاصة'); assert.equal(originalNote.isPinned, false);
    assert.equal((await human.event.get()).data()!.status, 'routed');

    moderator = false; night = true;
    for (const reason of ['subscribe', 'price', 'payment', 'paywall_media']) {
      const payment = await seed(reason, 'high'); await run(payment);
      assert.equal((await payment.event.get()).data()!.route, 'queue');
      assert.equal((await payment.gateway.get()).data()!.escalated, true);
      assert.equal((await payment.gateway.get()).data()!.assignedModerator, undefined);
    }
    assert.equal(salesCalls.length, 0, 'payment NEVER reaches sales AI, including inside the AI window');

    const cv = await seed(); await Promise.all([run(cv), run(cv)]); await run(cv);
    assert.equal(salesCalls.length, 1);
    assert.equal(salesCalls[0][0], cv.gatewayId);
    assert.deepEqual(salesCalls[0][5], { syntheticInbound: SANAD_HANDOFF_SYNTHETIC_INBOUND.cv_request, afterSanadHandoff: true });
    assert.notEqual((await cv.gateway.get()).data()!.escalated, true);
    assert.equal((await cv.event.get()).data()!.route, 'sales_ai');
    night = false;
    const day = await seed(); await run(day);
    assert.equal((await day.event.get()).data()!.route, 'queue'); assert.equal(salesCalls.length, 1);

    moderator = true;
    const crash = await seed();
    await run(crash, { assignGatewayConversation: async () => { throw new Error('simulated crash before finish'); } });
    const crashNote = (await crash.note.get()).data();
    assert.equal((await crash.event.get()).data()!.status, 'routing');
    await run(crash); assert.equal((await crash.event.get()).data()!.attempts, 1, 'active lease is not reclaimed');
    now += 60_001; await run(crash); await run(crash);
    assert.equal((await crash.event.get()).data()!.status, 'routed');
    assert.equal((await crash.event.get()).data()!.attempts, 2);
    assert.equal((await crash.gateway.collection('notes').get()).size, 1);
    assert.deepEqual((await crash.note.get()).data(), crashNote, 'retry preserves the original note');

    const fenced = await seed();
    await run(fenced, { assignGatewayConversation: async () => {
      await fenced.event.update({ lease: { owner: 'another-worker', untilMs: now + 60_000 } });
    } });
    assert.equal((await fenced.event.get()).data()!.status, 'routing', 'stale finish cannot overwrite another lease');
    assert.equal((await fenced.gateway.get()).data()!.sanad.handoff.status, 'pending');

    moderator = false; night = true;
    const ambiguous = await seed(); let ambiguousCalls = 0;
    await run(ambiguous, { salesAi: async () => { ambiguousCalls++; throw new Error('ambiguous sales invocation'); } });
    now += 60_001; await run(ambiguous); await run(ambiguous);
    assert.equal(ambiguousCalls, 1); assert.equal((await ambiguous.event.get()).data()!.route, 'queue');
    assert.equal((await ambiguous.gateway.get()).data()!.escalated, true);

    const waiting = await seed();
    const reply = await put(`sanad_outbox/${waiting.handoffId}_0`, { convId: waiting.id, turnKey: waiting.inboundId, status: 'queued' });
    await run(waiting); assert.equal((await waiting.event.get()).data()!.status, 'pending');
    assert.equal(salesCalls.length, 1, 'handoff reply goes out first');
    await reply.update({ status: 'sent' }); await run(waiting); assert.equal(salesCalls.length, 2);

    // X7: runtime and session gates can never hand a dry/off conversation to the sales AI.
    for (const gate of ['dry', 'disabled', 'killed', 'session_off', 'not_allowlisted'] as const) {
      const gated = await seed(); const callsBefore: number = salesCalls.length;
      runtime = { enabled: gate !== 'disabled', killed: gate === 'killed', dryRun: gate === 'dry' };
      await run(gated, { ...(gate === 'session_off' ? { readSession: async () => ({ mode: 'off' }) } : {}),
        ...(gate === 'not_allowlisted' ? { env: { SANAD_GATEWAY_SESSIONS: '' } } : {}) });
      assert.equal(salesCalls.length, callsBefore);
      assert.equal((await gated.event.get()).data()!.route, 'queue');
      assert.equal((await gated.gateway.get()).data()!.escalated, true);
    }
    runtime = { enabled: true, killed: false, dryRun: false };
    // A fulfilled AI call is not proof of an answer; only the newest, newer AI message qualifies.
    for (const answer of ['missing', 'old', 'other_sender', 'newer_inbound'] as const) {
      const silent = await seed(); let calls = 0;
      await run(silent, { salesAi: async () => {
        calls++;
        if (answer !== 'missing') await put(`gateway_messages/${silent.handoffId}_answer`, {
          conversationId: silent.gatewayId, sentBy: answer === 'other_sender' ? 'sanad-system' : 'ai-gateway',
          timestamp: Timestamp.fromMillis(answer === 'old' ? now : now + 1),
        });
        if (answer === 'newer_inbound') await put(`gateway_messages/${silent.handoffId}_inbound`, {
          conversationId: silent.gatewayId, timestamp: Timestamp.fromMillis(now + 2),
        });
      } });
      await run(silent);
      const event = (await silent.event.get()).data()!, conversation = (await silent.gateway.get()).data()!;
      assert.equal(calls, 1); assert.equal(event.salesAiStartedAtMs, now);
      assert.equal(event.route, 'queue'); assert.equal(event.routingRoute, 'queue');
      assert.equal(conversation.sanad.handoff.route, 'queue');
      assert.equal(conversation.escalated, true); assert.equal(conversation.escalationReason, 'sanad:cv_request');
      assert.equal(conversation.escalatedAt.toMillis(), now);
    }

    const missing = await seed(); await missing.gateway.delete(); await run(missing);
    assert.equal((await missing.event.get()).data()!.status, 'failed', 'reverse link resolves a missing gateway conversation');
    // The tick can also run without a conversation scope.
    await routeSanadHandoffs({}, deps);
    assert.equal((await missing.event.get()).data()!.status, 'failed');

    const ai = await seed();
    await ai.gateway.set({ brandId: 'cveeez', messageCount: 3, sanad: { owner: 'sanad' } }, { merge: true });
    await put(`gateway_messages/${prefix}_secret`, { conversationId: ai.gatewayId, privacy: 'sanad', direction: 'inbound',
      content: { text: 'PRIVATE-CV', caption: 'PRIVATE-PREVIEW' }, timestamp: Timestamp.fromMillis(now) });
    await put(`gateway_messages/${prefix}_secret_reply`, { conversationId: ai.gatewayId, privacy: 'sanad', direction: 'outbound',
      sentBy: 'sanad-system', content: { text: 'PRIVATE-HANDOFF' }, timestamp: Timestamp.fromMillis(now) });
    const privateAudio = await put(`gateway_messages/${prefix}_audio`, { conversationId: ai.gatewayId, privacy: 'sanad', type: 'audio' });
    const publicText = 'عايز تفاصيل خدمة السي في';
    await put(`gateway_messages/${prefix}_public`, { conversationId: ai.gatewayId, direction: 'inbound',
      content: { text: publicText }, timestamp: Timestamp.fromMillis(now + 1) });
    let modelCalls = 0;
    const model = { generateReply: async (input: { clientMessage: string; conversationHistory: string }) => {
      modelCalls++; assert.ok(!input.conversationHistory.includes('PRIVATE'));
      assert.ok(input.conversationHistory.includes(publicText));
      assert.equal(input.clientMessage, SANAD_HANDOFF_SYNTHETIC_INBOUND.cv_request);
      assert.ok(input.conversationHistory.endsWith('العميل: ' + SANAD_HANDOFF_SYNTHETIC_INBOUND.cv_request));
      return { reply: 'تفضل', intent: 'cv', confidence: 1 };
    } };
    assert.equal(await generateGatewaySuggestion(ai.gatewayId, 'cveeez', undefined, undefined, undefined, model), null);
    assert.equal(modelCalls, 0, 'Sanad owner is blocked before the model');
    const beforeClassification = (await ai.gateway.get()).data();
    await classifyConversationIfDue(ai.gatewayId, 'gateway_conversations', 'gateway_messages');
    assert.deepEqual((await ai.gateway.get()).data(), beforeClassification, 'classifier writes nothing for Sanad owner');
    assert.deepEqual(await transcribeAndStore({ messagesCollection: 'gateway_messages', messageDocId: privateAudio.id,
      audioUrl: 'http://127.0.0.1/private-audio' }), { ok: false, reason: 'disabled' });
    await ai.gateway.set({ sanad: { owner: 'human' } }, { merge: true });
    const history = await buildGatewayHistory(ai.gatewayId, 'الشركة');
    assert.equal(history.history, 'العميل: ' + publicText);
    assert.ok(await generateGatewaySuggestion(ai.gatewayId, 'cveeez', undefined, undefined,
      { syntheticInbound: SANAD_HANDOFF_SYNTHETIC_INBOUND.cv_request }, model));
    assert.equal(modelCalls, 1);
    await ai.gateway.set({ sanad: { handoff: { priority: 'high' } } }, { merge: true });
    assert.equal(await generateGatewaySuggestion(ai.gatewayId, 'cveeez', undefined, undefined, undefined, model), null);
    assert.equal(modelCalls, 1);

    // Audience selection + final dispatch, using real emulator queries and stub transports only.
    await put('gateway_brands/' + brand, { label: 'test', followUp: { ...DEFAULT_STAGE_FOLLOW_UP, enabled: true } });
    await put('gateway_sessions/' + session, { label, status: 'WORKING', brandId: brand });
    const older = Date.now() - 4 * 86_400_000;
    const audience: { id: string; phone: string; ref: FirebaseFirestore.DocumentReference }[] = [];
    for (const [index, sanad] of [{ owner: 'sanad' }, { owner: 'human', stopped: true, stopInboundAtMs: older + 1000 }, { owner: 'human' }].entries()) {
      const phone = '201' + String(810_000_000 + Number.parseInt(prefix.slice(4, 8), 16) * 10 + index).padStart(9, '0');
      const id = session + '__' + phone;
      const ref = await put('gateway_conversations/' + id, { brandId: brand, channelNumberId: session, clientPhone: phone,
        lastMessageAt: Timestamp.fromMillis(older), lastMessageDirection: 'outbound', stageOverride: 'thinking', stageSource: 'moderator',
        stageFollowUpDueAt: 0, sanad });
      await put('whatsapp_conversations/' + phone, { clientPhone: phone, lastMessageAt: Timestamp.fromMillis(older) });
      audience.push({ id, phone, ref });
    }
    const selected = await buildCampaignAudience({ numberLabels: [label], maxRecipients: 100, includeUnimported: false }, brand);
    assert.ok(!selected.entries.some(e => audience.slice(0, 2).some(a => a.id === e.conversationId)));
    assert.ok(selected.entries.some(e => e.conversationId === audience[2].id));
    assert.equal(selected.excluded.sanad, 2);
    const firstContact = await buildFirstContactAudience({ sessions: [{ name: session, label }], maxRecipients: 100, lastActivityDays: 30 });
    assert.ok(firstContact.excluded.sanad >= 2);

    const recipient = { conversationId: audience[2].id, phone: audience[2].phone, address: audience[2].phone } as GatewayCampaignRecipient;
    assert.equal(await revalidateRecipient(recipient, { id: prefix } as GatewayCampaign), null);
    await audience[2].ref.set({ sanad: { owner: 'sanad' } }, { merge: true });
    assert.equal(await revalidateRecipient(recipient, { id: prefix } as GatewayCampaign), 'sanad', 'ownership changed after selection');
    let sends = 0; const sentIds: string[] = [];
    await lockRef.delete();
    const followDeps = { db, now: Date.now(), cairoHour: 12,
      claimSlot: async () => ({ allowed: true, reason: 'ok' }),
      sendText: async () => { sends++; return 'stub'; },
      saveOutbound: async (input: { conversationId: string }) => { sentIds.push(input.conversationId); }, isNumberDown: () => false };
    const follow = await runStageFollowUps(followDeps);
    assert.equal(sends, 0); assert.ok(follow.skipped.sanad >= 2); assert.ok(follow.skipped.opted_out >= 1);
    for (const customer of [audience[0], audience[2]])
      assert.equal((await customer.ref.get()).data()!.stageFollowUpDueAt, null, 'Sanad ownership removes sales follow-ups');
    assert.equal((await audience[1].ref.get()).data()!.stageFollowUpDueAt, followDeps.now + 86_400_000);
    // A takeover while claiming the shared send slot is caught by the final check.
    await audience[2].ref.set({ sanad: { owner: 'human' }, stageFollowUpDueAt: 0 }, { merge: true });
    const race = await runStageFollowUps({ ...followDeps, claimSlot: async () => {
      await audience[2].ref.set({ sanad: { owner: 'sanad' } }, { merge: true }); return { allowed: true, reason: 'ok' };
    } });
    assert.equal(sends, 0); assert.ok(race.skipped.sanad >= 1);
    // #105: a later customer inbound permits sales follow-ups after STOP, but never while Sanad owns the thread.
    for (const customer of [audience[0], audience[1]]) await customer.ref.update({
      lastInboundAt: Timestamp.fromMillis(older + 2000), lastMessageAt: Timestamp.fromMillis(older + 3000), stageFollowUpDueAt: 0,
    });
    const resumed = await runStageFollowUps(followDeps);
    assert.equal(sends, 1); assert.deepEqual(sentIds, [audience[1].id]); assert.ok(resumed.skipped.sanad >= 1);
    sanadLog.info('test', 'Passed handoff routing, leases, private AI histories, classifier and campaign/follow-up exclusions');
  } finally {
    for (const path of paths) await db.doc(path).delete();
    if (oldLock) await lockRef.set(oldLock); else await lockRef.delete();
    await deleteApp(app);
  }
}
main().catch(error => { sanadLog.error('test', 'Gateway handoff emulator suite failed', error); process.exitCode = 1; });
