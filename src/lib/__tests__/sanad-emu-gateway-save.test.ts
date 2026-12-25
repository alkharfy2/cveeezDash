import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { gatewayAliasDocId, gatewayInboundId, gatewayMessageRef, gatewayWorkId } from '../sanad/gateway/ids';
import { OFF_GATE, type SanadGatewayGate } from '../sanad/gateway/config';
import { decideNewConversationOwner, textHash } from '../sanad/gateway/ownership';
import { buildGatewayConversationId, buildGatewayLidConversationId, gatewayDedupKey, lidDigits } from '../gateway/normalize';
import { validateInboundId } from '../sanad/funnel/store';
import { conversationIdFor } from '../sanad/funnel/ids';
import { sanadLog } from '../sanad/redact';
import { step } from '../sanad/funnel/engine';
import { buildFunnelServices } from '../sanad/funnel/services';
import { acquireLease, commitTurn, ensureConversation } from '../sanad/funnel/store';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import * as copy from '../sanad/funnel/copy';
import type { WahaMessagePayload, WahaWebhookEnvelope } from '../types/gateway';

const NOW = 1_795_348_800_000;
async function scenario(name: string, run: () => Promise<void>) {
  await run(); sanadLog.info('test', name);
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', 'Skipped gateway save: FIRESTORE_EMULATOR_HOST not set'); return;
  }
  // Default app is mandatory: save.ts uses getAdminDb() -> getApp().
  const app = initializeApp({ projectId: 'demo-sanad' });
  const db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  const session = 'sanad-e-t2-' + randomUUID().slice(0, 8);
  const live: SanadGatewayGate = { routing: 'live', goLiveAtMs: NOW - 1000 };
  const transfer: SanadGatewayGate = { ...live, routing: 'transfer_only' };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/api/' + session + '/lids/')) {
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ pn: null }));
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  process.env.WAHA_BASE_URL = 'http://127.0.0.1:' + address.port;
  process.env.WAHA_API_KEY = 'test';
  process.env.SANAD_ID_PEPPER = 'sanad-gateway-emulator-only-pepper-'.repeat(2);
  delete process.env.SANAD_GATEWAY_SESSIONS;
  const paths = new Set<string>();
  const track = (collection: string, id: string) => { const ref = db.collection(collection).doc(id); paths.add(ref.path); return ref; };
  let counter = 0;
  function envelope(overrides: Partial<WahaMessagePayload> = {}): WahaWebhookEnvelope<WahaMessagePayload> {
    const phone = '201' + String(++counter).padStart(9, '0');
    return { id: randomUUID(), timestamp: NOW, event: 'message', session, metadata: { brandId: 'test', label: 'test' },
      me: { id: '201999999999@c.us' }, payload: { id: 'false_' + phone + '@c.us_' + randomUUID(), timestamp: NOW / 1000,
        from: phone + '@c.us', to: '201999999999@c.us', body: 'السلام عليكم', type: 'chat', ...overrides } };
  }
  function refs(env: WahaWebhookEnvelope<WahaMessagePayload>) {
    const party = env.payload.fromMe ? env.payload.to : env.payload.from;
    const convId = party.includes('@lid') ? buildGatewayLidConversationId(session, party)
      : buildGatewayConversationId(session, party.split('@')[0]);
    const inboundId = gatewayInboundId(session, env.payload.id);
    return { convId, inboundId, conv: track('gateway_conversations', convId),
      msg: track('gateway_messages', gatewayDedupKey(session, env.payload.id)),
      work: track('sanad_gateway_work', gatewayWorkId(inboundId)) };
  }
  const owned = () => decideNewConversationOwner({ gate: live, aliasKnown: false, adLead: false,
    firstKind: 'text', firstText: 'السلام عليكم', messageAtMs: NOW, nowMs: NOW })!;
  try {
    await track('gateway_sessions', session).set({ brandId: 'test', label: 'test' });
    const { saveGatewayInboundMessage: save, saveHistoricalGatewayMessage: historical,
      saveGatewayOutboundMessage: outbound, saveGatewayPhoneOutbound: phoneOutbound } = await import('../gateway/save');
    const { assignConversation } = await import('../whatsapp/assign');
    const deps = { db, assignConversation, supersedeGatewaySuggestions: async () => {} };
    const saveWithGate = (env: WahaWebhookEnvelope<WahaMessagePayload>, gate = live) => save(env, { sanadGate: async () => gate });

    await scenario('#166: a no to the sharing counts in a chat that staff hold', async () => {
      for (const [body, owner, refused] of [['ماتبعتوش ملفي لشركات', 'human', true], ['ابعتوا ملفي لشركات', 'human', false], ['ماتبعتوش ملفي لشركات', 'sanad', false]] as const) {
        const env = envelope({ body }), r = refs(env), subjectId = 'subject-' + randomUUID(), convId = conversationIdFor('gateway', r.convId);
        await r.conv.set({ sanad: { ...owned(), owner, protected: true } });
        await track('sanad_conversations', convId).set({ subjectId });
        const no = track('sanad_talent_optouts', convId);
        assert.ok((await saveWithGate(env)).saved);
        const saved = (await no.get()).data();
        if (refused) assert.deepEqual(saved, { out: true, subjectId, byUid: 'customer', atMs: NOW });
        else assert.equal(saved, undefined, owner === 'sanad' ? 'the funnel answers and records it' : body);
      }
    });
    await scenario('STOP: pasted control phrases do not suppress or revoke; explicit commands still do', async () => {
      for (const command of ['delete my data', 'stop messages', 'stop please', 'بطل']) {
        const env = envelope({ body: 'محاسب خبرة خمس سنين في القاهرة وبشتغل على Excel وOdoo. '.repeat(3) + `"${command}"` });
        const r = refs(env), subjectId = 'subject-' + randomUUID();
        await r.conv.set({ sanad: owned() });
        await track('sanad_conversations', conversationIdFor('gateway', r.convId)).set({ subjectId });
        const subject = track('sanad_file_subjects', subjectId);
        const optout = track('broadcast_optouts', env.payload.from.split('@')[0]);
        const saved = await saveWithGate(env);
        assert.ok(saved.saved && !saved.duplicate); assert.equal(saved.sanad?.control, null);
        assert.equal((await subject.get()).exists, false); assert.equal((await optout.get()).exists, false);
        const conv = (await r.conv.get()).data()!;
        assert.equal(conv.optedOut, undefined); assert.equal(conv.campaignOptedOut, undefined);
        assert.equal(conv.sanad.stopInboundAtMs, undefined); assert.equal(conv.sanad.erasureInboundAtMs, undefined);
        assert.equal((await r.work.get()).data()!.control, null);
        const direct = envelope({ from: env.payload.from, body: command }), directRefs = refs(direct);
        const result = await saveWithGate(direct);
        assert.ok(result.saved && !result.duplicate);
        assert.equal(result.sanad?.control, command === 'delete my data' ? 'erasure' : 'stop');
        if (command === 'delete my data') assert.equal((await subject.get()).data()?.revoked, true);
        else {
          assert.equal((await r.conv.get()).data()?.optedOut, true);
          assert.equal((await optout.get()).data()?.source, 'sanad_stop');
        }
        assert.equal((await directRefs.work.get()).exists, true);
      }
    });
    await scenario('STOP: only the delivered pending question authorizes 1; confirmed controls persist gateway fences', async () => {
      for (const kind of ['stop', 'erasure'] as const) {
        const command = kind === 'stop' ? 'stop messages' : 'delete my data';
        const env = envelope({ body: 'محاسب خبرة خمس سنين في القاهرة وبشتغل على Excel وOdoo. '.repeat(3) + command });
        const r = refs(env), convId = conversationIdFor('gateway', r.convId);
        await r.conv.set({ sanad: owned(), clientPhone: '+' + env.payload.from.split('@')[0] });
        await saveWithGate(env);
        const convRef = track('sanad_conversations', convId);
        const stored = await ensureConversation(db, { convId, transport: 'gateway', numberHash: 'test-number', nowMs: NOW });
        const subject = track('sanad_file_subjects', stored.subjectId);
        const optout = track('broadcast_optouts', env.payload.from.split('@')[0]);
        const services = buildFunnelServices({ db, env: process.env, nowMs: NOW, convId, numberHash: stored.numberHash,
          subjectId: stored.subjectId, transport: 'gateway', blobStore: memoryBlobStore(), moderatorActive: async () => true,
          llm: { providersFor: () => [], transcribersFor: () => [] }, search: null, gmail: null });
        const input = { kind: 'inbound' as const, adLead: false,
          message: { id: r.inboundId, atMs: NOW, kind: 'text' as const, text: env.payload.body!, file: null } };
        const prompted = await step(stored.state, input, services);
        assert.deepEqual(prompted.replies, [{ kind: 'text', text: kind === 'stop' ? copy.CONFIRM_STOP : copy.CONFIRM_ERASURE }]);
        const commit = async (result: typeof prompted, inboundId: string, work: typeof r, atMs: number) => {
          assert.equal((await acquireLease(db, convId, 'test-controls', atMs)).ok, true);
          paths.add(convRef.collection('inbound').doc(inboundId).path);
          for (let i = 0; i < result.replies.length; i++) track('sanad_outbox', `${convId}_${inboundId}_${i}`);
          await commitTurn(db, { convId, owner: 'test-controls', nowMs: atMs, state: result.state, transcript: [], inboundId,
            consents: result.consents, handoff: result.handoff, events: result.events, rotateSubject: result.erase,
            triggerAtMs: atMs, replies: result.replies, gateway: { gatewayConversationId: r.convId, session,
              workId: work.work.id, messageDocId: work.msg.id, storedFileId: null } });
          for (const row of (await db.collection('sanad_funnel_events').where('convId', '==', convId).get()).docs) paths.add(row.ref.path);
        };
        await commit(prompted, r.inboundId, r, NOW);
        assert.equal((await subject.get()).exists, false); assert.equal((await optout.get()).exists, false);
        const pending = prompted.state.pendingControl!;
        const question = track('sanad_outbox', `${convId}_${r.inboundId}_0`);
        assert.equal(await services.controlQuestionDelivered!(pending, NOW + 3000), false, 'queued question is not delivered');
        await question.update({ status: 'sent', providerMessageId: 'test-question-' + r.inboundId,
          ack: { level: 1, atMs: NOW + 1000 } });
        assert.equal(await services.controlQuestionDelivered!(pending, NOW + 3000), false, 'server ack is not delivery');
        await question.update({ ack: { level: 2, atMs: NOW + 1000 } });
        assert.equal(await services.controlQuestionDelivered!(pending, NOW + 1000), false, 'answer must follow delivery');
        assert.equal(await services.controlQuestionDelivered!(pending, NOW + 3000, 'unrelated-question'), false);
        const quotedRef = gatewayMessageRef(session, 'test-question-' + r.inboundId);
        assert.equal(await services.controlQuestionDelivered!(pending, NOW + 3000, quotedRef), true);
        const yes = envelope({ from: env.payload.from, body: '1', timestamp: (NOW + 3000) / 1000 });
        const yesRefs = refs(yes); await saveWithGate(yes);
        const confirmed = await step(prompted.state, { kind: 'inbound', adLead: false,
          message: { id: yesRefs.inboundId, atMs: NOW + 3000, kind: 'text', text: '1', file: null, quotedRef } }, services);
        assert.equal(confirmed.state.stage, kind === 'stop' ? 'stopped' : 'erased');
        await commit(confirmed, yesRefs.inboundId, yesRefs, NOW + 3000);
        const gateway = (await r.conv.get()).data()!;
        if (kind === 'stop') {
          assert.equal(gateway.optedOut, true); assert.equal(gateway.campaignOptedOut, true);
          assert.equal(gateway.sanad.stopInboundAtMs, NOW + 3000);
          assert.equal((await optout.get()).data()?.source, 'sanad_stop');
        } else {
          assert.equal((await subject.get()).data()?.revoked, true);
          assert.equal(gateway.sanad.erasureInboundAtMs, NOW + 3000);
          assert.equal(gateway.sanad.erasureInputSeq, (await yesRefs.work.get()).data()!.seq);
        }
      }
    });

    // (1) Exact legacy message/conversation/result shape, both default-off and injected-off/error.
    for (const mode of ['default', 'injected', 'error'] as const) {
      const env = envelope({ type: 'image', body: 'caption', hasMedia: true,
        media: { url: 'http://127.0.0.1/media', mimetype: 'image/png', filename: 'test.png' } });
      const r = refs(env);
      const result = mode === 'default' ? await save(env) : mode === 'injected' ? await saveWithGate(env, OFF_GATE)
        : await save(env, { sanadGate: async () => { throw new Error('test gate failure'); } });
      const msg = (await r.msg.get()).data()!, conv = (await r.conv.get()).data()!;
      assert.ok(msg.createdAt instanceof Timestamp); assert.ok(msg.updatedAt instanceof Timestamp);
      const at = Timestamp.fromMillis(NOW), createdAt = msg.createdAt;
      const phone = env.payload.from.split('@')[0];
      assert.deepEqual(msg, { id: r.msg.id, conversationId: r.convId, from: phone, to: '201999999999', direction: 'inbound',
        type: 'image', content: { caption: 'caption', mimeType: 'image/png', fileName: 'test.png' }, status: 'delivered',
        timestamp: at, metadata: {}, createdAt, updatedAt: msg.updatedAt, transport: 'gateway', brandId: 'test',
        channelNumberId: session, channelNumberDisplay: 'test', providerMessageId: env.payload.id, dedupKey: r.msg.id, mediaPending: true });
      assert.deepEqual(conv, { id: r.convId, clientName: phone, clientPhone: '+' + phone, lastMessage: '[image]',
        lastMessageAt: at, lastMessageDirection: 'inbound', lastInboundAt: at, status: 'active', updatedAt: createdAt,
        isInServiceWindow: true, transport: 'gateway', brandId: 'test', channelNumberId: session, channelNumberDisplay: 'test',
        firstMessageAt: at, createdAt, unreadCount: 1, messageCount: 1 });
      assert.deepEqual(result, { saved: true, duplicate: false, conversationId: r.convId, brandId: 'test', channelNumberId: session,
        customerPhone: phone, customerLid: null, messageDocId: r.msg.id, providerMessageId: env.payload.id, needsMedia: true,
        mediaUrl: 'http://127.0.0.1/media', mediaMime: 'image/png', messageType: 'image', text: 'caption' });
      assert.equal((await r.work.get()).exists, false);
      assert.deepEqual(await saveWithGate(env, OFF_GATE), { saved: true, duplicate: true, conversationId: r.convId });
    }
    // (2), (11) First live greeting: decision + opaque work + privacy, atomically and deduped.
    const fresh = envelope(), freshRefs = refs(fresh);
    const freshResult = await saveWithGate(fresh);
    assert.ok(freshResult.saved && !freshResult.duplicate);
    assert.deepEqual(freshResult.sanad, { owned: true, workId: freshRefs.work.id, inboundId: freshRefs.inboundId,
      protected: true, control: null });
    const field = (await freshRefs.conv.get()).data()!.sanad;
    assert.equal(field.owner, 'sanad'); assert.equal(field.reason, 'new_after_go_live'); assert.equal(field.seq, 1); assert.equal(field.protected, true);
    assert.equal((await freshRefs.msg.get()).data()!.privacy, 'sanad');
    const work = (await freshRefs.work.get()).data()!;
    validateInboundId(work.inboundId); assert.equal(work.inboundId, freshRefs.inboundId);
    assert.deepEqual(work, { session, gatewayConversationId: freshRefs.convId, messageDocId: freshRefs.msg.id,
      inboundId: freshRefs.inboundId, atMs: NOW, seq: 1, kind: 'text', control: null, status: 'pending', attempts: 0,
      createdAtMs: field.sinceMs, updatedAtMs: field.sinceMs });
    assert.equal((await freshRefs.conv.get()).data()!.sanadInputSeq, 1);
    const sameSecond = envelope({ from: fresh.payload.from, body: '1' }), sameSecondRefs = refs(sameSecond);
    await saveWithGate(sameSecond);
    assert.equal((await sameSecondRefs.work.get()).data()!.seq, 2);
    assert.equal((await sameSecondRefs.work.get()).data()!.atMs, work.atMs);
    assert.equal((await freshRefs.conv.get()).data()!.sanadInputSeq, 2);
    await freshRefs.work.update({ attempts: 2 });
    assert.deepEqual(await saveWithGate(fresh), { saved: true, duplicate: true, conversationId: freshRefs.convId, sanadWorkId: freshRefs.work.id });
    assert.equal((await freshRefs.work.get()).data()!.attempts, 2, 'duplicate never resets worker progress');
    assert.equal((await db.collection('gateway_messages').where('conversationId', '==', freshRefs.convId).get()).size, 2);
    assert.equal((await db.collection('sanad_gateway_work').where('gatewayConversationId', '==', freshRefs.convId).get()).size, 2);
    await scenario('quoted WhatsApp ids are normalized and only keyed hashes reach saved Sanad work', async () => {
      const key = 'quoted-private-key-' + randomUUID();
      for (const raw of [`true_201555555555@c.us_${key}`, key]) {
        const env = envelope({ body: '1', replyTo: { id: raw } }), r = refs(env);
        await r.conv.set({ sanad: owned() });
        await saveWithGate(env);
        const expected = gatewayInboundId(session, key);
        assert.equal(gatewayMessageRef(session, raw), expected);
        const work = (await r.work.get()).data()!, message = (await r.msg.get()).data()!;
        assert.equal(work.quotedRef, expected); assert.equal(message.quotedRef, expected);
        for (const row of [work, message]) {
          assert(!JSON.stringify(row).includes(raw)); assert(!JSON.stringify(row).includes(key));
        }
      }
    });
    await scenario('Gmail disconnect creates durable control work after handoff and with routing off', async () => {
      for (const owner of ['human', 'sanad']) for (const gate of [live, OFF_GATE]) {
        const env = envelope({ body: owner === 'human' ? 'افصل الإيميل' : 'disconnect gmail' }), r = refs(env);
        await r.conv.set({ sanad: { ...owned(), owner } });
        const result = await saveWithGate(env, gate);
        assert.ok(result.saved && !result.duplicate);
        assert.equal(result.sanad?.control, 'gmail_disconnect'); assert.equal(result.sanad?.workId, r.work.id);
        assert.equal((await r.work.get()).data()!.status, 'pending');
        assert.equal((await r.conv.get()).data()!.sanad.owner, owner);
        assert.equal((await r.conv.get()).data()!.optedOut, undefined);
      }
    });

    async function humanCase(env: WahaWebhookEnvelope<WahaMessagePayload>, reason: string, detail?: string) {
      const r = refs(env), result = await saveWithGate(env);
      assert.ok(result.saved && !result.duplicate); assert.equal(result.sanad?.owned, false); assert.equal(result.sanad?.workId, null);
      const field = (await r.conv.get()).data()!.sanad;
      assert.equal(field.owner, 'human'); assert.equal(field.reason, reason); assert.equal(field.seq, 1); assert.equal(field.protected, false);
      assert.equal(field.detail, detail); assert.ok(!('privacy' in (await r.msg.get()).data()!)); assert.equal((await r.work.get()).exists, false);
    }
    // (3) Phone alias, (4) LID-only alias: fake WAHA returns pn:null; no production lookup.
    const known = envelope();
    await track('sanad_gateway_aliases', gatewayAliasDocId(session, 'phone', known.payload.from.split('@')[0])).set({ inventory: true });
    await humanCase(known, 'inventory_known');
    const lid = '88' + String(++counter).padStart(12, '0') + '@lid';
    const knownLid = envelope({ from: lid });
    await track('sanad_gateway_aliases', gatewayAliasDocId(session, 'lid', lidDigits(lid)!)).set({ inventory: true });
    await humanCase(knownLid, 'inventory_known');
    assert.equal((await refs(knownLid).conv.get()).data()!.clientPhone, null);
    // (5)-(8) New sales cases retain the usual flow without privacy or work.
    // Owner Dec 12 (1-ب): a click-to-WhatsApp ad lead goes to Sanad; a known alias does not keep it with sales.
    for (const aliasKnown of [false, true]) {
      const ad = envelope({ _data: { ctwaContext: { sourceId: 'test-ad' } } }), adRefs = refs(ad);
      if (aliasKnown) await track('sanad_gateway_aliases', gatewayAliasDocId(session, 'phone', ad.payload.from.split('@')[0])).set({ inventory: true });
      const adResult = await saveWithGate(ad);
      assert.ok(adResult.saved && !adResult.duplicate); assert.equal(adResult.sanad?.owned, true);
      const adField = (await adRefs.conv.get()).data()!.sanad;
      assert.equal(adField.owner, 'sanad'); assert.equal(adField.reason, 'new_after_go_live'); assert.equal(adField.detail, 'ad_lead');
      assert.equal((await adRefs.msg.get()).data()!.privacy, 'sanad');
    }
    await humanCase(envelope({ body: 'بكام', _data: { ctwaContext: { sourceId: 'test-ad' } } }), 'cv_first_message', 'price');
    for (const [body, intent] of [['عايز اعمل CV', 'cv'], ['بكام', 'price'], ['معنديش cv', 'no_cv']])
      await humanCase(envelope({ body }), 'cv_first_message', intent);
    await humanCase(envelope({ type: 'image', hasMedia: true, media: { mimetype: 'image/png' } }), 'media_first');
    await humanCase(envelope({ timestamp: (NOW - 2000) / 1000 }), 'before_go_live');
    // (9) Existing sales has no automatic takeover; human handoff retains durable privacy.
    for (const sanad of [undefined, { ...owned(), owner: 'human', reason: 'handoff', protected: true, seq: 4 }]) {
      const env = envelope(), r = refs(env);
      await r.conv.set({ id: r.convId, ...(sanad ? { sanad } : {}) });
      await saveWithGate(env);
      assert.deepEqual((await r.conv.get()).data()!.sanad, sanad);
      const message = (await r.msg.get()).data()!;
      if (sanad?.protected) assert.equal(message.privacy, 'sanad', 'human ownership cannot expose a protected message');
      else assert.ok(!('privacy' in message));
      assert.equal((await r.work.get()).exists, false, 'privacy does not transfer human conversations back to Sanad');
    }
    // (10), (12) Existing Sanad ownership survives dry/off; privacy survives disablement.
    for (const gate of [live, transfer, OFF_GATE]) {
      const env = envelope({ type: 'ptt', hasMedia: true, media: { mimetype: 'audio/ogg' } }), r = refs(env), sanad = owned();
      await r.conv.set({ id: r.convId, sanad });
      const result = await saveWithGate(env, gate);
      assert.ok(result.saved && !result.duplicate);
      assert.deepEqual((await r.conv.get()).data()!.sanad, sanad);
      const msg = (await r.msg.get()).data()!;
      assert.equal(msg.privacy, 'sanad'); assert.ok(!('mediaPending' in msg));
      assert.equal((await r.work.get()).exists, gate.routing !== 'off');
      // Even with the gate off the route must learn the chat is Sanad's, so it never runs the public media path.
      if (gate.routing === 'off') assert.deepEqual(result.sanad, { owned: true, workId: null, inboundId: null, protected: true, control: null });
      else { assert.equal(result.sanad?.owned, true); assert.equal((await r.work.get()).data()!.kind, 'voice'); }
    }
    // (13) History and live race on a new identity/message: never an owner without durable work.
    for (let i = 0; i < 8; i++) {
      const env = envelope(), r = refs(env);
      // A save that loses the race may fail on the emulator's lock timeout: production callers catch the history
      // save, and WAHA re-delivers a live webhook that answered 500 — so retry the live save once, as WAHA would.
      const [first, second] = await Promise.allSettled(i % 2 ? [saveWithGate(env), historical(env)] : [historical(env), saveWithGate(env)]);
      if ((i % 2 ? first : second).status === 'rejected') await saveWithGate(env);
      const conv = (await r.conv.get()).data()!, msg = (await r.msg.get()).data()!;
      if (conv.sanad?.owner === 'sanad') {
        assert.equal((await r.work.get()).data()!.status, 'pending'); assert.equal(msg.privacy, 'sanad');
      } else { assert.ok(!('sanad' in conv)); assert.equal((await r.work.get()).exists, false); }
    }
    // (14) Moderator reply changes owner once; Sanad's own mirror does not.
    for (const sentBy of ['moderator-test', 'sanad-system']) {
      const env = envelope(), r = refs(env), sanad = owned();
      await r.conv.set({ id: r.convId, sanad, assignedModerator: 'moderator-test' });
      const providerMessageId = 'out_' + randomUUID(); track('gateway_messages', gatewayDedupKey(session, providerMessageId));
      await outbound({ session, brandId: 'test', customerPhone: env.payload.from.split('@')[0], conversationId: r.convId,
        text: 'reply', providerMessageId, sentBy }, deps);
      const after = (await r.conv.get()).data()!.sanad;
      if (sentBy === 'sanad-system') assert.deepEqual(after, sanad);
      else { assert.equal(after.owner, 'human'); assert.equal(after.reason, 'human_reply'); assert.equal(after.seq, 2);
        assert.equal(after.protected, true); assert.equal(after.decidedBy, sentBy); }
    }
    await scenario('moderator reply on a non-Sanad conversation adds no Sanad metadata', async () => {
      const env = envelope(), r = refs(env);
      await r.conv.set({ id: r.convId, assignedModerator: 'moderator-test' });
      const providerMessageId = 'out_' + randomUUID(); track('gateway_messages', gatewayDedupKey(session, providerMessageId));
      await outbound({ session, brandId: 'test', customerPhone: env.payload.from.split('@')[0], conversationId: r.convId,
        text: 'ordinary reply', providerMessageId, sentBy: 'moderator-test' }, deps);
      const after = (await r.conv.get()).data()!;
      assert.equal(after.sanad, undefined);
      assert.equal(after.handoffOrigin, undefined); assert.equal(after.lastStaffMessageAtMs, undefined);
      assert.equal((await r.work.get()).exists, false);
      assert.equal((await r.msg.get()).exists, false); // The ordinary outbound has its own provider id.
    });
    // (15) Phone echo matching +/-120s keeps ownership; a genuine reply takes over. Duplicate cannot flip again.
    for (const echo of [true, false]) {
      const env = envelope({ fromMe: true, from: '201999999999@c.us', to: '201' + String(++counter).padStart(9, '0') + '@c.us',
        body: echo ? ' Sanad reply ' : 'human reply' }), r = refs(env);
      const sanad = { ...owned(), lastSendTextHash: textHash('Sanad reply'), lastSendAtMs: NOW - 120_000 };
      await r.conv.set({ id: r.convId, sanad });
      const result = await phoneOutbound(env);
      assert.ok(result.saved && !result.duplicate);
      assert.equal(result.sanad?.owned, true); assert.equal(result.needsMedia, false);
      const msg = (await r.msg.get()).data()!;
      assert.equal(msg.privacy, 'sanad'); assert.equal(msg.mediaPending, undefined);
      assert.equal(msg.sentBy, echo ? 'sanad-system' : 'phone');
      if (echo) { assert.equal(msg.sentByName, 'سند'); assert.equal(msg.automated, true); }
      const after = (await r.conv.get()).data()!.sanad;
      if (echo) assert.deepEqual(after, sanad);
      else { assert.equal(after.owner, 'human'); assert.equal(after.reason, 'human_reply'); assert.equal(after.seq, 2);
        assert.equal(after.protected, true); assert.equal(after.decidedBy, 'phone'); }
      await phoneOutbound(env); assert.deepEqual((await r.conv.get()).data()!.sanad, after);
    }
    // A genuine phone media reply is private before its ownership flip, including with the gate off.
    {
      const env = envelope({ fromMe: true, to: '201' + String(++counter).padStart(9, '0') + '@c.us',
        type: 'image', hasMedia: true, media: { mimetype: 'image/png' } }), r = refs(env);
      await r.conv.set({ sanad: owned() });
      const result = await phoneOutbound(env);
      assert.ok(result.saved && !result.duplicate);
      assert.equal(result.needsMedia, false); assert.equal(result.sanad?.owned, true);
      assert.equal((await r.msg.get()).data()!.privacy, 'sanad');
      assert.equal((await r.msg.get()).data()!.mediaPending, undefined);
      assert.equal((await r.conv.get()).data()!.sanad.owner, 'human');
    }
    // Control messages survive an off gate in both owned and handed-off protected conversations.
    for (const owner of ['sanad', 'human']) {
      const env = envelope({ body: 'STOP' }), r = refs(env);
      await r.conv.set({ sanad: { ...owned(), owner } });
      const result = await saveWithGate(env, OFF_GATE);
      assert.ok(result.saved && !result.duplicate);
      assert.equal(result.sanad?.control, 'stop');
      const conv = (await r.conv.get()).data()!;
      assert.equal(conv.optedOut, true); assert.equal(conv.campaignOptedOut, true);
      assert.equal(conv.sanad.stopInboundAtMs, NOW); assert.ok(conv.sanad.stopRequestedAtMs);
      // Control work is durable even with the gate off (the engine records the stop once Sanad runs again).
      assert.equal(conv.sanadInputSeq, 1); assert.equal((await r.work.get()).data()!.seq, 1);
      assert.equal(result.sanad?.workId, r.work.id, 'the worker runs controls even while the session is off');
      const optout = track('broadcast_optouts', env.payload.from.split('@')[0]);
      assert.equal((await optout.get()).data()!.source, 'sanad_stop');
    }
    // Captions use the same control grammar, and revoke the current subject before acknowledgment.
    for (const gate of [live, OFF_GATE]) {
      const env = envelope({ body: 'امسح بياناتي', type: 'document', hasMedia: true,
        media: { mimetype: 'application/pdf' } }), r = refs(env);
      const subjectId = 'subject-' + randomUUID();
      await r.conv.set({ sanad: owned() });
      await track('sanad_conversations', conversationIdFor('gateway', r.convId)).set({ subjectId });
      const subject = track('sanad_file_subjects', subjectId);
      const result = await saveWithGate(env, gate);
      assert.ok(result.saved && !result.duplicate); assert.equal(result.sanad?.control, 'erasure');
      assert.equal((await r.conv.get()).data()!.sanad.erasureInboundAtMs, NOW);
      assert.ok((await r.conv.get()).data()!.sanad.erasureRequestedAtMs);
      assert.equal((await subject.get()).data()!.revoked, true);
      // Erasure work exists with the gate off too: only its turn rotates the revoked subject and schedules the purge.
      const work = (await r.work.get()).data()!;
      assert.equal((await r.conv.get()).data()!.sanad.erasureInputSeq, work.seq);
    }
    // A missing production pepper skips only revocation; the erasure and its timestamp still persist.
    {
      const env = envelope({ body: 'امسح بياناتي' }), r = refs(env);
      await r.conv.set({ sanad: owned() });
      const nodeEnv = process.env.NODE_ENV, pepper = process.env.SANAD_ID_PEPPER;
      try {
        Object.assign(process.env, { NODE_ENV: 'production' }); delete process.env.SANAD_ID_PEPPER;
        const result = await saveWithGate(env, OFF_GATE);
        assert.ok(result.saved && !result.duplicate); assert.equal(result.sanad?.control, 'erasure');
        assert.equal((await r.conv.get()).data()!.sanad.erasureInboundAtMs, NOW);
        assert.equal((await r.work.get()).exists, false);
      } finally {
        if (nodeEnv === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV'); else Object.assign(process.env, { NODE_ENV: nodeEnv });
        process.env.SANAD_ID_PEPPER = pepper;
      }
    }
    await scenario('stage5a: durable privacy across human handoff and masked previews', async () => {
      const env = envelope({ body: 'synthetic receipt', type: 'image', hasMedia: true, media: { mimetype: 'image/png' } });
      const r = refs(env); await r.conv.set({ id: r.convId, sanad: { ...owned(), owner: 'human' } });
      const saved = await saveWithGate(env, OFF_GATE);
      assert(saved.saved && !saved.duplicate && saved.sanad?.protected && !saved.sanad.owned);
      const message = (await r.msg.get()).data()!;
      assert.equal(message.privacy, 'sanad'); assert.equal(message.mediaPending, undefined); assert.equal(message.sanadHandoffMedia, true);
      const funnel = (await track('sanad_conversations', conversationIdFor('gateway', r.convId)).get()).data()!;
      assert.equal(funnel.subjectId, message.sanadSubjectId);
      assert.equal(funnel.state.lastGenuineInboundMs, message.timestamp.toMillis());
      assert.equal((await r.conv.get()).data()!.lastMessage, '[محتوى سند خاص]');
      const providerMessageId = 'stage5a-out-' + randomUUID();
      const out = track('gateway_messages', gatewayDedupKey(session, providerMessageId));
      await outbound({ session, brandId: 'test', customerPhone: env.payload.from.split('@')[0], conversationId: r.convId,
        text: 'synthetic private reply', providerMessageId, sentBy: 'mod' }, { ...deps, assignConversation: async () => ({ changed: false, reason: 'synthetic' }) });
      assert.equal((await out.get()).data()!.privacy, 'sanad');
      assert.equal((await r.conv.get()).data()!.lastMessage, '[محتوى سند خاص]');
    });
    // (16) History after protection tags both directions and never changes ownership or creates work.
    for (const fromMe of [false, true]) {
      const env = envelope({ fromMe, type: 'image', hasMedia: true, media: { mimetype: 'image/png' },
        ...(fromMe ? { from: '201999999999@c.us', to: '201' + String(++counter).padStart(9, '0') + '@c.us' } : {}) });
      const r = refs(env), sanad = owned(); await r.conv.set({ id: r.convId, sanad });
      assert.equal(await historical(env), 'saved'); const msg = (await r.msg.get()).data()!;
      assert.equal(msg.privacy, 'sanad'); assert.equal(msg.mediaPending, undefined);
      assert.deepEqual((await r.conv.get()).data()!.sanad, sanad); assert.equal((await r.work.get()).exists, false);
    }
    sanadLog.info('test', 'Passed all 16 gateway save scenarios, legacy-off shape, privacy, dedup and history races');
  } finally {
    try {
      for (const path of paths) await db.doc(path).delete();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await deleteApp(app);
    }
  }
}
main().catch(error => { sanadLog.error('test', 'Gateway save emulator suite failed', error); process.exitCode = 1; });
