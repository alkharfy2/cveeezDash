import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped gateway actions: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: 'demo-sanad' }), db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  const session = `actions-${randomUUID().slice(0, 8)}`, now = Date.now();
  process.env.SANAD_ID_PEPPER = 'gateway-actions-test-only-'.repeat(3);
  process.env.SANAD_GATEWAY_SESSIONS = session;
  const env = { NODE_ENV: 'test', SANAD_ID_PEPPER: process.env.SANAD_ID_PEPPER, SANAD_GATEWAY_SESSIONS: session };
  const runtime = { enabled: true, killed: false, dryRun: true };
  const { performGatewayAction } = await import('../sanad/gateway/actions');
  const { inventoryStep, setGatewayMode } = await import('../sanad/gateway/inventory');
  const { runFunnelTurn } = await import('../sanad/funnel/runner');
  const { memoryBlobStore } = await import('../sanad/storage/blob-store');
  const { conversationIdFor } = await import('../sanad/funnel/ids');
  const { gatewayAliasDocId } = await import('../sanad/gateway/ids');
  const { gatewayIdentity } = await import('../sanad/gateway/identity');
  const copy = await import('../sanad/funnel/copy');
  const sessionRef = db.doc(`sanad_gateway_sessions/${session}`);
  const ref = (n: number) => db.doc(`gateway_conversations/${session}__20100000${String(n).padStart(4, '0')}`);
  const deps = { db, env, blobStore: memoryBlobStore(), runtimeFresh: async () => runtime, moderatorActive: async () => true };
  async function seed(n: number, patch: Record<string, unknown> = {}) {
    await ref(n).set({ channel: 'gateway', channelNumberId: session, brandId: 'test',
      clientPhone: `20100000${String(n).padStart(4, '0')}`, lastInboundAt: Timestamp.fromMillis(now), ...patch });
  }
  let actionClock = now + 1000;
  const act = (n: number, action: 'transfer' | 'return' = 'transfer') => performGatewayAction(deps,
    { conversationId: ref(n).id, action, uid: 'moderator', role: 'admin', atMs: ++actionClock });
  const outbox = async (n: number) => (await db.collection('sanad_outbox').where('gatewayConversationId', '==', ref(n).id).get())
    .docs.map(d => d.data());
  const requested: string[] = [];
  let lidsUnavailable = false;
  const server = createServer((req, res) => {
    requested.push(req.url!); res.setHeader('Content-Type', 'application/json');
    const url = new URL(req.url!, 'http://127.0.0.1');
    if (url.pathname.endsWith('/chats/overview')) {
      const offset = Number(url.searchParams.get('offset'));
      const ids = offset === 0 ? Array.from({ length: 100 }, (_, i) => `20111111${String(i).padStart(4, '0')}@c.us`)
        : ['700001@lid', '123@g.us'];
      res.end(JSON.stringify(ids.map(id => ({ id }))));
    } else if (url.pathname.endsWith('/lids')) {
      if (lidsUnavailable) { res.statusCode = 404; res.end('{}'); }
      else res.end(JSON.stringify([{ lid: '700002@lid', pn: '201222220001@c.us' }]));
    }
    else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert(address && typeof address !== 'string');
  process.env.WAHA_BASE_URL = `http://127.0.0.1:${address.port}`;
  process.env.WAHA_API_KEY = 'loopback-test-only';
  // Import after binding the fake: the WAHA client captures its configuration at module load.
  const { wahaChatOverviewPage, wahaLidsPage } = await import('../gateway/waha-client');
  const invDeps = { db, env, chatsPage: wahaChatOverviewPage, lidsPage: wahaLidsPage };
  try {
    await sessionRef.set({ mode: 'transfer_only' });
    await seed(1, { sanad: { owner: 'human', seq: 5, reason: 'ad_lead', protected: false } });
    assert.deepEqual(await act(1), { ok: true, stage: 'routing', queuedReplies: 1 });
    assert.equal((await ref(1).get()).data()!.sanad.owner, 'sanad');
    assert.equal((await ref(1).get()).data()!.sanad.seq, 6);
    assert.deepEqual((await outbox(1)).map(d => [d.text, d.status, d.ownerSeq]), [[copy.ROUTING_QUESTION, 'queued', 6]]);
    // While dry, only an admin may hand a chat to Sanad (its replies are only recorded).
    await seed(9); await assert.rejects(performGatewayAction(deps, { conversationId: ref(9).id, action: 'transfer',
      uid: 'moderator', role: 'moderator', atMs: now + 5 }), /dry_admin_only/);
    assert.equal((await ref(9).get()).data()!.sanad, undefined);
    await seed(2, { lastInboundAt: Timestamp.fromMillis(now - 86_400_001) });
    await assert.rejects(act(2), /inbound_too_old/);
    await seed(3, { optedOut: true }); await assert.rejects(act(3), /opted_out/);
    await seed(4); await sessionRef.update({ mode: 'off' }); await assert.rejects(act(4), /session_off/);
    await sessionRef.update({ mode: 'transfer_only' });
    await act(4); assert.equal((await ref(4).get()).data()!.sanad.seq, 1);
    // Use a real engine handoff, then return it to the engine's saved resume stage.
    const identity = gatewayIdentity(ref(1).id, (await ref(1).get()).data()!);
    await runFunnelTurn({ ...deps, runtime, nowMs: now + 10 }, { transport: 'gateway', ...identity,
      gateway: { gatewayConversationId: ref(1).id, session, workId: null, messageDocId: null, storedFileId: null },
      input: { kind: 'inbound', adLead: false, message: { id: 'handoff', kind: 'text', text: '2', file: null, atMs: now + 10 } } });
    assert.equal((await ref(1).get()).data()!.sanad.owner, 'human');
    await ref(1).update({ escalated: true, escalationReason: 'sanad:cv_request' });
    const returned = await act(1, 'return'); assert.equal(returned.stage, 'routing');
    const resumed = (await ref(1).get()).data()!;
    assert.equal(resumed.sanad.owner, 'sanad'); assert.equal(resumed.sanad.seq, 8);
    assert.equal(resumed.escalated, false); assert.equal(resumed.escalationReason, undefined);
    assert((await outbox(1)).some(d => d.text === copy.ROUTING_QUESTION && d.ownerSeq === 8 && d.status === 'queued'));
    // A failed turn restores the owner and increments the fence once more.
    await seed(5);
    await assert.rejects(performGatewayAction({ ...deps, turn: async () => { throw new Error('injected_failure'); } },
      { conversationId: ref(5).id, action: 'transfer', uid: 'moderator', role: 'admin', atMs: now + 20 }), /injected_failure/);
    assert.equal((await ref(5).get()).data()!.sanad.owner, 'human');
    assert.equal((await ref(5).get()).data()!.sanad.reason, 'action_rollback');
    assert.equal((await ref(5).get()).data()!.sanad.seq, 2);
    await seed(6);
    await assert.rejects(performGatewayAction({ ...deps, turn: async () => {
      await ref(6).update({ 'sanad.owner': 'human', 'sanad.seq': 99 }); throw new Error('later_decision');
    } }, { conversationId: ref(6).id, action: 'transfer', uid: 'moderator', role: 'admin', atMs: now + 21 }), /later_decision/);
    assert.equal((await ref(6).get()).data()!.sanad.seq, 99);
    await assert.rejects(setGatewayMode(db, session, 'live', 'admin', async () => ({ ...runtime, dryRun: false })), /inventory_incomplete/);
    await seed(7, { clientLid: '700003@lid' });
    const seedBatch = db.batch();
    for (let i = 0; i < 301; i++) seedBatch.set(db.doc(`gateway_conversations/${session}__inventory_${String(i).padStart(4, '0')}`),
      { channelNumberId: session, clientPhone: `20133333${String(i).padStart(4, '0')}`, clientLid: `${800000 + i}@lid` });
    await seedBatch.commit();
    let inventory = await inventoryStep(invDeps, session, 'admin');
    assert.equal(inventory.phase, 'waha_chats'); assert.equal(inventory.cursor, 100);
    for (let i = 0; inventory.status !== 'complete' && i < 10; i++) inventory = await inventoryStep(invDeps, session, 'admin');
    assert.equal(inventory.status, 'complete'); assert.equal(inventory.phase, 'done');
    assert(requested.some(url => url.includes('offset=100'))); assert(requested.some(url => url.includes('/lids?')));
    const expected: ['phone' | 'lid', string][] = [
      ...Array.from({ length: 100 }, (_, i): ['phone', string] => ['phone', `20111111${String(i).padStart(4, '0')}`]),
      ['lid', '700001'], ['lid', '700002'], ['phone', '201222220001'], ['lid', '700003'],
      ...Array.from({ length: 7 }, (_, i): ['phone', string] => ['phone', `20100000${String(i + 1).padStart(4, '0')}`]),
      ...Array.from({ length: 301 }, (_, i): ['phone', string] => ['phone', `20133333${String(i).padStart(4, '0')}`]),
      ...Array.from({ length: 301 }, (_, i): ['lid', string] => ['lid', String(800000 + i)]),
    ];
    const aliasDocs = await db.getAll(...expected.map(([kind, digits]) => db.doc(`sanad_gateway_aliases/${gatewayAliasDocId(session, kind, digits, env)}`)));
    for (const [i, doc] of aliasDocs.entries()) {
      const [kind] = expected[i];
      assert(doc.exists, `${kind} alias exists`); assert.equal(doc.data()!.kind, kind);
      assert.deepEqual(Object.keys(doc.data()!).sort(), ['atMs', 'kind', 'session', 'source']);
    }
    await assert.rejects(setGatewayMode(db, session, 'live', 'admin', async () => runtime), /runtime_dry/);
    await setGatewayMode(db, session, 'live', 'admin', async () => ({ ...runtime, dryRun: false }), now);
    assert.equal((await sessionRef.get()).data()!.goLiveAtMs, now);
    await assert.rejects(inventoryStep(invDeps, session, 'admin'), /inventory_live/);
    const { saveGatewayInboundMessage } = await import('../gateway/save');
    const saved = await saveGatewayInboundMessage({ id: randomUUID(), event: 'message', timestamp: now,
      session, metadata: { brandId: 'test' }, payload: { id: 'inventory_known', from: '201111110000@c.us',
        to: '201999999999@c.us', type: 'chat', body: 'السلام عليكم', timestamp: (now + 30) / 1000 } },
    { sanadGate: async () => ({ routing: 'live', goLiveAtMs: now }) });
    assert(saved.saved);
    const known = await db.doc(`gateway_conversations/${session}__201111110000`).get();
    assert.equal(known.data()!.sanad.reason, 'inventory_known'); assert.equal(known.data()!.sanad.owner, 'human');
    await setGatewayMode(db, session, 'off', 'admin', async () => runtime);
    await setGatewayMode(db, session, 'transfer_only', 'admin', async () => runtime);
    lidsUnavailable = true;
    const unavailable = await inventoryStep(invDeps, session, 'admin', true);
    assert.equal(unavailable.status, 'running'); assert.equal(unavailable.phase, 'waha_chats');
    await inventoryStep(invDeps, session, 'admin');
    const skipped = await inventoryStep(invDeps, session, 'admin');
    assert.equal(skipped.phase, 'firestore'); assert(skipped.notes.includes('lids_unavailable'));
    console.log('✓ Gateway action turns, rollback fencing, checkpointed loopback inventory and mode guards');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await db.terminate(); await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
