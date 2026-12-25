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
  const { generateGatewaySuggestion, buildGatewayHistory, gatewaySuggestionReason, saveGatewaySuggestion } = await import('../gateway/gateway-ai');
  const { saveGatewayOutboundMessage } = await import('../gateway/save');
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
  let now = Date.UTC(2026, 11, 18, 3, 29), serial = 0, moderator = false;
  const alerts: Parameters<SanadHandoffDeps['alertHuman']>[0][] = [];
  let salesCalls: Parameters<SanadHandoffDeps['salesAi']>[] = [];
  let assigned = 0;
  let runtime = { enabled: true, killed: false, dryRun: false };
  const deps: SanadHandoffDeps = { db, now: () => now, hasActiveHuman: async () => moderator,
    env: { SANAD_GATEWAY_SESSIONS: session }, runtimeFresh: async () => ({ ...runtime }),
    readSession: async () => ({ mode: 'live' }),
    // The real one has its own test (sanad-emu-payment-check).
    checkPayment: async () => ({ settled: false, findingAr: 'مفيش رسالة تحويل', again: false }),
    salesAiSwitches: async () => ({ ok: true }),
    alertHuman: async input => { alerts.push(input); },
    salesAi: async (...args) => {
      salesCalls.push(args);
      await put(`gateway_messages/${prefix}_${args[1]}`, { conversationId: args[0], sentBy: 'ai-gateway',
        timestamp: Timestamp.fromMillis(now + 1) });
      return { sent: true, reason: 'sent' };
    },
    assignGatewayConversation: async (id, brandId) => {
      assert.equal(brandId, brand); assigned++;
      await db.collection('gateway_conversations').doc(id).set({ assignedModerator: prefix + '_mod' }, { merge: true });
    } };
  async function seed(reason = 'cv_request', priority: 'normal' | 'high' = 'normal') {
    const id = prefix + '_' + ++serial, gatewayId = id + '_gateway', inboundId = 'in_' + serial;
    const handoffId = id + '_' + inboundId;
    const handoff = { reason, priority, atMs: now, status: 'pending' };
    const gateway = await put('gateway_conversations/' + gatewayId, { brandId: brand, channelNumberId: session, clientPhone: '201000000000',
      sanad: { owner: 'human', seq: 2, protected: true, convId: id, handoff, lastSendAtMs: now } });
    await put('sanad_conversations/' + id, { transport: 'gateway', gateway: { conversationId: gatewayId, session } });
    const event = await put('sanad_handoffs/' + handoffId, { ...handoff, inboundId, noteAr: 'سند — ملاحظة خاصة', convId: id, transport: 'gateway' });
    const note = track(`gateway_conversations/${gatewayId}/notes/sanad_${handoffId}`);
    return { id, gatewayId, gateway, event, note, handoffId, inboundId };
  }
  const run = (c: { gatewayId: string }, extra: Partial<SanadHandoffDeps> = {}) => routeSanadHandoffs({ gatewayConversationId: c.gatewayId }, { ...deps, ...extra });
  async function checkAlert(c: Awaited<ReturnType<typeof seed>>, expected: 0 | 1) {
    await run(c);
    const all = alerts.filter(a => a.handoffId === c.handoffId), matching = all.filter(a => !a.ownerOnly);
    // 2026-12-25: a CV or LinkedIn order always reaches the owner once, whoever answers it.
    const done = (await c.event.get()).data()!;
    if (Object.hasOwn(SANAD_HANDOFF_SYNTHETIC_INBOUND, done.reason) && done.status === 'routed') { assert.equal(all.length, 1); assert.equal(all[0].clientPhone, '201000000000'); }
    else assert.equal(all.length, matching.length);
    assert.equal(matching.length, expected);
    if (expected) assert.equal(matching[0].gatewayId, c.gatewayId);
    assert.equal((await c.event.get()).data()!.humanAlertAtMs != null, !!expected);
  }
  const lockRef = db.doc('cron_locks/stage-follow-up');
  const oldLock = (await lockRef.get()).data();
  try {
    assert.equal(gatewaySuggestionReason('low_confidence_0.45'), 'low_confidence');
    assert.equal(gatewaySuggestionReason('daily_cap_reached_80/80'), 'daily_cap_reached');
    assert.equal(gatewaySuggestionReason('private provider detail'), 'error');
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
    await checkAlert(human, 0);
    assert.equal(alerts.at(-1)?.ownerOnly, true, 'a moderator has the chat: only the owner hears of the order');
    const linkedin = await seed('linkedin_request'); await run(linkedin); await checkAlert(linkedin, 0);
    assert.deepEqual([alerts.at(-1)?.reason, alerts.at(-1)?.ownerOnly], ['linkedin_request', true]); assigned--;
    for (const assignedModerator of ['', 'AI', '   ']) {
      const unassigned = await seed();
      await run(unassigned, { assignGatewayConversation: async () => { await unassigned.gateway.update({ assignedModerator }); } });
      assert.equal((await unassigned.event.get()).data()!.route, 'moderator');
      await checkAlert(unassigned, 1);
      assert.equal(alerts.at(-1)?.assignedModerator, undefined);
    }

    moderator = false;
    for (const reason of ['subscribe', 'price', 'payment', 'paywall_media', 'cv_request']) {
      const payment = await seed(reason, 'high'); await run(payment);
      assert.equal((await payment.event.get()).data()!.route, 'queue');
      assert.equal((await payment.gateway.get()).data()!.escalated, true);
      assert.equal((await payment.gateway.get()).data()!.assignedModerator, undefined);
      await checkAlert(payment, 1);
    }
    assert.equal(salesCalls.length, 0, 'payment NEVER reaches sales AI, including inside the AI window');

    const cv = await seed(); await Promise.all([run(cv), run(cv)]); await run(cv);
    assert.equal(salesCalls.length, 1);
    assert.equal(salesCalls[0][0], cv.gatewayId);
    assert.deepEqual(salesCalls[0][5], { syntheticInbound: SANAD_HANDOFF_SYNTHETIC_INBOUND.cv_request, afterSanadHandoff: true });
    assert.notEqual((await cv.gateway.get()).data()!.escalated, true);
    assert.equal((await cv.event.get()).data()!.route, 'sales_ai');
    assert.equal((await cv.event.get()).data()!.salesAiOutcome, 'sent');
    await checkAlert(cv, 0);
    now = Date.UTC(2026, 11, 18, 14, 23); // 16:23 Cairo
    const day = await seed(); await run(day);
    assert.equal((await day.event.get()).data()!.route, 'sales_ai'); assert.equal(salesCalls.length, 2);
    await checkAlert(day, 0);

    for (const reason of ['env_kill_switch', 'brand_autosend_disabled', 'ai_disabled'] as const) {
      const off = await seed('price_cv');
      await off.gateway.update({ assignedModerator: prefix + '_owner', clientName: 'اختبار' });
      const disabled: Partial<SanadHandoffDeps> = { salesAiSwitches: async () => ({ ok: false, reason }) };
      await Promise.all([run(off, disabled), run(off, disabled)]);
      await checkAlert(off, 1);
      const event = (await off.event.get()).data()!;
      assert.equal(event.route, 'queue'); assert.equal(event.salesAiOutcome, reason);
      assert.equal(event.salesAiStartedAtMs, undefined); assert.equal(salesCalls.length, 2);
      assert.equal(alerts.at(-1)?.assignedModerator, prefix + '_owner');
      assert.equal(alerts.at(-1)?.clientName, 'اختبار');
      assert.equal(alerts.at(-1)?.reason, 'price_cv');
      assert.equal(event.clientName, undefined);
    }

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
    await checkAlert(crash, 0);

    const fenced = await seed();
    await run(fenced, { assignGatewayConversation: async () => {
      await fenced.event.update({ lease: { owner: 'another-worker', untilMs: now + 60_000 } });
    } });
    assert.equal((await fenced.event.get()).data()!.status, 'routing', 'stale finish cannot overwrite another lease');
    assert.equal((await fenced.gateway.get()).data()!.sanad.handoff.status, 'pending');

    await checkAlert(fenced, 0);
    moderator = false;
    const ambiguous = await seed(); let ambiguousCalls = 0;
    await run(ambiguous, { salesAi: async () => { ambiguousCalls++; throw new Error('ambiguous sales invocation'); } });
    now += 180_001; await run(ambiguous); await run(ambiguous); // the AI claim (SALES_AI_LEASE_MS) outlives the routing claim
    assert.equal(ambiguousCalls, 1); assert.equal((await ambiguous.event.get()).data()!.route, 'queue');
    assert.equal((await ambiguous.gateway.get()).data()!.escalated, true);
    await checkAlert(ambiguous, 1);

    const expired = await seed();
    let slowMaySend: boolean | undefined, maySend: boolean | undefined;
    await run(expired, { salesAi: async (...args) => {
      now += 60_001; // Dec 18: the model ladder took 56 s; the AI claim must outlive the 60 s routing claim
      slowMaySend = await args[6]!((await expired.gateway.get()).data()!);
      now += 120_000;
      maySend = await args[6]!((await expired.gateway.get()).data()!);
      return { sent: false, reason: 'handoff_changed' };
    } });
    assert.equal(slowMaySend, true, 'a slow model ladder still sends inside the AI claim');
    assert.equal(maySend, false, 'the pre-send guard rejects an expired lease');
    assert.equal((await expired.event.get()).data()!.humanAlertAtMs, undefined, 'stale run cannot claim an alert');
    await checkAlert(expired, 1);
    assert.equal((await expired.event.get()).data()!.salesAiOutcome, 'send_unconfirmed');

    const recovered = await seed();
    await recovered.event.update({ status: 'routing', routingRoute: 'sales_ai', salesAiStartedAtMs: now,
      lease: { owner: 'expired', untilMs: now - 1 } });
    await put(`gateway_messages/${recovered.handoffId}_answer`, { conversationId: recovered.gatewayId,
      sentBy: 'ai-gateway', timestamp: Timestamp.fromMillis(now + 1) });
    await checkAlert(recovered, 0);
    assert.equal((await recovered.event.get()).data()!.route, 'sales_ai', 'a mirrored answer survives a crash before completion');
    assert.equal(salesCalls.length, 2, 'no model replay for either expired lease');

    const linked = await seed('payment', 'high');
    const stale = await put('gateway_conversations/' + linked.gatewayId + '_stale', { sanad: { convId: linked.id } });
    assert.equal((await run({ gatewayId: stale.id })).held, 1);
    assert.equal((await linked.event.get()).data()!.lease, null, 'stale reverse link releases the routing lease');
    await checkAlert(linked, 1);

    const waiting = await seed();
    const reply = await put(`sanad_outbox/${waiting.handoffId}_0`, { convId: waiting.id, turnKey: waiting.inboundId, status: 'queued' });
    await run(waiting); assert.equal((await waiting.event.get()).data()!.status, 'pending');
    assert.equal(salesCalls.length, 2, 'handoff reply goes out first');
    await reply.update({ status: 'sent' }); await run(waiting); assert.equal(salesCalls.length, 3);
    await checkAlert(waiting, 0);

    // X7: runtime and session gates can never hand a dry/off conversation to the sales AI.
    for (const gate of ['dry', 'disabled', 'killed', 'session_off', 'not_allowlisted'] as const) {
      const gated = await seed(); const callsBefore: number = salesCalls.length;
      runtime = { enabled: gate !== 'disabled', killed: gate === 'killed', dryRun: gate === 'dry' };
      await run(gated, { ...(gate === 'session_off' ? { readSession: async () => ({ mode: 'off' }) } : {}),
        ...(gate === 'not_allowlisted' ? { env: { SANAD_GATEWAY_SESSIONS: '' } } : {}) });
      assert.equal(salesCalls.length, callsBefore);
      assert.equal((await gated.event.get()).data()!.route, 'queue');
      assert.equal((await gated.gateway.get()).data()!.escalated, true);
      await checkAlert(gated, 1);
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
        return { sent: true, reason: 'sent' };
      } });
      await run(silent);
      const event = (await silent.event.get()).data()!, conversation = (await silent.gateway.get()).data()!;
      assert.equal(calls, 1); assert.equal(event.salesAiStartedAtMs, now);
      assert.equal(event.route, 'queue'); assert.equal(event.routingRoute, 'queue');
      assert.equal(conversation.sanad.handoff.route, 'queue');
      assert.equal(conversation.escalated, true); assert.equal(conversation.escalationReason, 'sanad:cv_request');
      assert.equal(conversation.escalatedAt.toMillis(), now);
      await checkAlert(silent, 1);
    }

    const refused = await seed();
    await run(refused, { salesAi: async () => ({ sent: false, reason: 'human_active' }) });
    const refusedEvent = (await refused.event.get()).data()!;
    assert.equal(refusedEvent.salesAiOutcome, 'human_active'); assert.equal(refusedEvent.salesAiCompletedAtMs, now);
    assert.equal(refusedEvent.route, 'queue'); await checkAlert(refused, 1);

    const deleted = await seed();
    await run(deleted, { salesAi: async () => {
      await deleted.gateway.delete();
      return { sent: false, reason: 'conversation_missing' };
    } });
    assert.equal((await deleted.gateway.get()).exists, false);
    await checkAlert(deleted, 1);
    const draft = track('gateway_ai_suggestions/' + deleted.handoffId);
    await assert.rejects(saveGatewaySuggestion(deleted.gatewayId, draft.id, brand, session, now,
      { suggestedReply: 'test', intent: 'cv', confidence: 1, suggestedAction: 'none' }));
    assert.equal((await draft.get()).exists, false, 'a deleted conversation leaves no orphan draft');
    await assert.rejects(saveGatewayOutboundMessage({ session, brandId: brand, conversationId: deleted.gatewayId,
      customerPhone: null, text: 'test', sentBy: 'ai-gateway', providerMessageId: deleted.handoffId }), /conversation_missing/);
    assert.equal((await deleted.gateway.get()).exists, false, 'neither AI write can revive a deleted conversation');

    const alertFailure = await seed('payment', 'high');
    const routed = await run(alertFailure, { alertHuman: async input => {
      assert.equal((await alertFailure.event.get()).data()!.humanAlertAtMs, now);
      alerts.push(input);
      throw new Error('ambiguous delivery');
    } });
    assert.equal(routed.routed, 1);
    await checkAlert(alertFailure, 1);
    await alertFailure.event.update({ status: 'pending' });
    await checkAlert(alertFailure, 1);

    const missing = await seed(); await missing.gateway.delete(); await run(missing);
    assert.equal((await missing.event.get()).data()!.status, 'failed', 'reverse link resolves a missing gateway conversation');
    await checkAlert(missing, 1);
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
