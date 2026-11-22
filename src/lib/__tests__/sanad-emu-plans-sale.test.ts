import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import type { ActivationRequest, ActivationResult } from '../sanad/plans/activate';
import type { Subscription } from '../sanad/plans/types';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped plans sale: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: 'demo-sanad' }), db = getFirestore(app);
  const { activateSanad, activationIdFor, resumeActivation } = await import('../sanad/plans/activate');
  const { recordSanadSale } = await import('../gateway/sanad-sale');
  const { registerSaleCore } = await import('../whatsapp/register-sale-core');
  const { saveSanadPlans, DEFAULT_SANAD_PLANS } = await import('../sanad/plans/config');
  const { memoryBlobStore } = await import('../sanad/storage/blob-store');
  const { conversationIdFor } = await import('../sanad/funnel/ids');
  const { invalidateBrandRegistry } = await import('../brands/server');
  const prefix = `sale-${randomUUID().slice(0, 8)}`, session = prefix, nowMs = Date.now();
  const op = { uid: prefix, name: 'مشرف الاختبار', role: 'admin' };
  const env = { NODE_ENV: 'test', SANAD_ID_PEPPER: 'plans-sale-test-pepper-'.repeat(3), SANAD_GATEWAY_SESSIONS: session };
  const runtime = { enabled: true, killed: false, dryRun: false };
  const deps = { db, env, runtime, blobStore: memoryBlobStore(), moderatorActive: async () => true,
    recordSale: recordSanadSale.bind(null, op) };
  const guardedFetch = globalThis.fetch;
  let blockedPurchases = 0;
  globalThis.fetch = (async (input, init) => {
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    if (!url.startsWith('https://graph.facebook.com/')) return guardedFetch(input, init);
    try { return await guardedFetch(input, init); }
    catch (error) {
      assert.match(String(error), /sanad L0 guard/);
      blockedPurchases++; throw error;
    }
  }) as typeof fetch;
  async function request(suffix: string, test = false, planId = 'sanad_eng_30d'): Promise<ActivationRequest> {
    const id = `${session}__${suffix}`, phone = '201000000001';
    await db.doc(`gateway_conversations/${id}`).set({ channel: 'gateway', channelNumberId: session,
      clientName: 'عميل الاختبار', clientPhone: phone, brandId: 'cveeez', assignedModerator: op.uid,
      assignedModeratorName: op.name, lastInboundAt: nowMs, sanad: { owner: 'human', seq: 1, protected: false } });
    return { transport: 'gateway', convId: conversationIdFor('gateway', id, env),
      gateway: { conversationId: id, session, chatKey: id, numberKey: `gw:${phone}` },
      planId, activationKey: randomUUID(), paymentMethod: 'vodafone_cash', test, nowMs, by: op };
  }
  const sub = async (req: ActivationRequest) => (await db.doc(`sanad_subscriptions/${req.convId}`).get()).data() as Subscription;
  const sales = (req: ActivationRequest) => db.collection('sales').where('conversationId', '==', req.gateway!.conversationId).get();
  function done(result: ActivationResult): asserts result is Extract<ActivationResult, { status: 'done' }> {
    assert.equal(result.status, 'done', JSON.stringify(result));
  }
  try {
    await db.doc('gateway_brands/cveeez').set({ status: 'active', features: { registerSale: true },
      ads: { meta: { pixelId: '123456789' } } });
    // Fake credentials force Purchase as far as fetch; the first-import guard rejects it before any network.
    await db.doc('brand_secrets/cveeez').set({ metaAccessToken: 'fake-guarded-test-token' });
    invalidateBrandRegistry();
    await db.doc(`sanad_gateway_sessions/${session}`).set({ mode: 'transfer_only' });
    await db.doc('sanad_seats/engineering').set({ held: 0 });
    await db.doc('sanad_config/plans').set(DEFAULT_SANAD_PLANS);
    const config = structuredClone(DEFAULT_SANAD_PLANS); config.plans[0].priceEgp = 1234;
    assert.equal((await saveSanadPlans(db, config, { by: op.uid, nowMs })).ok, true);
    const req = await request('paid');
    const first = await activateSanad(deps, req); done(first);
    assert.equal(first.saleId, `sanad_${activationIdFor(req.convId, req.activationKey)}`);
    const firstSales = await sales(req); assert.equal(firstSales.size, 1);
    const sale = firstSales.docs[0].data();
    assert.equal(sale.packageId, req.planId); assert.equal(sale.finalAmount, 1234);
    assert.equal(sale.paymentStatus, 'paid'); assert.equal(sale.createdBy, op.uid);
    assert.equal(sale.sanad.activationId, first.activationId); assert.equal(sale.sanad.track, 'engineering');
    assert.equal(sale.channel, 'gateway'); assert.equal(sale.discount, 0); assert.equal(sale.originalPrice, 1234);
    assert.equal(sale.clientPhone, '201000000001'); assert.equal(sale.clientName, 'عميل الاختبار');
    const gatewayRef = db.doc(`gateway_conversations/${req.gateway!.conversationId}`);
    assert.equal((await gatewayRef.get()).data()?.sanad.owner, 'sanad');
    const outbox = await db.collection('sanad_outbox').where('convId', '==', req.convId).get();
    assert(outbox.size > 0); assert(outbox.docs.every(d => d.data().status === 'queued'));
    assert.equal(blockedPurchases, 1, 'real sale core Purchase must hit the network guard and be swallowed');
    done(await activateSanad(deps, req)); assert.equal((await sales(req)).size, 1); assert.equal(blockedPurchases, 1);
    config.plans[0].priceEgp = 1456;
    assert.equal((await saveSanadPlans(db, config, { by: op.uid, nowMs: nowMs + 1 })).ok, true);
    const oldEnd = (await sub(req)).endsAtMs!;
    const renewal = await activateSanad(deps, { ...req, activationKey: randomUUID(), nowMs: nowMs + 2 }); done(renewal);
    assert.equal(renewal.kind, 'renewal'); assert.equal(renewal.subscription.endsAtMs, oldEnd + 30 * 86_400_000);
    assert.equal((await sales(req)).size, 2);
    assert.equal((await db.doc(`sales/${renewal.saleId}`).get()).data()?.finalAmount, 1456);
    const beforeSub = await sub(req), beforeOwner = (await gatewayRef.get()).data()!.sanad;
    const cv = await registerSaleCore({ json: async () => ({ conversationId: req.gateway!.conversationId, channel: 'gateway',
      packageId: 'cv-test', packageName: 'CV', finalAmount: 200, paymentStatus: 'paid', brandId: 'cveeez' }) }, op);
    assert.equal(cv.status, 200); assert.equal((await cv.json()).capiSent, false);
    assert.equal((await sales(req)).size, 3);
    assert.deepEqual(await sub(req), beforeSub); assert.deepEqual((await gatewayRef.get()).data()!.sanad, beforeOwner);
    assert.equal(blockedPurchases, 3);
    const dry = await request('dry', true); done(await activateSanad(deps, dry));
    assert.equal((await sales(dry)).size, 0); assert.equal((await sub(dry)).test, true);
    const unpriced = await request('unpriced', false, 'sanad_acc_30d');
    assert.deepEqual(await activateSanad(deps, unpriced), { status: 'refused', reason: 'price_unset' });
    assert.equal((await sales(unpriced)).size, 0);
    // The adapter must preserve the core's Arabic refusal for a moderator retry.
    await db.doc('gateway_brands/cveeez').update({ 'features.registerSale': false }); invalidateBrandRegistry();
    const retryReq = await request('retry');
    const failed = await activateSanad(deps, retryReq);
    assert.equal(failed.status, 'refused');
    if (failed.status === 'refused') { assert.equal(failed.reason, 'sale_failed'); assert.equal(failed.detail, 'تسجيل البيع مغلق'); }
    await db.doc('gateway_brands/cveeez').update({ 'features.registerSale': true }); invalidateBrandRegistry();
    done(await resumeActivation(deps, activationIdFor(retryReq.convId, retryReq.activationKey), { nowMs: nowMs + 3, recordSale: deps.recordSale }));
    assert.equal((await sales(retryReq)).size, 1);
    // LID-only buyers must stay null in sales, never a fabricated phone.
    const lid = await request('lid');
    await db.doc(`gateway_conversations/${lid.gateway!.conversationId}`).update({ clientPhone: null, clientLid: '123456@lid' });
    lid.gateway!.numberKey = 'gw-lid:123456';
    done(await activateSanad(deps, lid));
    assert.equal((await sales(lid)).docs[0].data().clientPhone, null);
    console.log('✓ Real Sanad sale core, guarded Purchase, configured renewal price, idempotency, CV sale, dry/unpriced and retry');
  } finally { globalThis.fetch = guardedFetch; await db.terminate(); await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
