import './sanad-test-guard';
import { seedPayment } from './sanad-payment-fixture';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import type { Activation, ActivationRequest, ActivationResult } from '../sanad/plans/activate';
import type { Subscription } from '../sanad/plans/types';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped plans sale: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: 'demo-sanad' }), db = getFirestore(app);
  const { activateSanad, activationIdFor, resumeActivation, resumeActivations, reviewActivation } = await import('../sanad/plans/activate');
  const { expireDueSubscriptions } = await import('../sanad/plans/expire');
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
    const price = (await db.doc('sanad_config/plans').get()).data()!.plans.find((p: { id: string }) => p.id === planId)?.priceEgp;
    return { transport: 'gateway', paymentId: test || price == null ? null : await seedPayment(db, nowMs, price), convId: conversationIdFor('gateway', id, env),
      gateway: { conversationId: id, session, chatKey: id, numberKey: `gw:${phone}` },
      planId, activationKey: randomUUID(), paymentMethod: 'vodafone_cash', test, nowMs, by: op, isAdmin: true };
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
    assert.equal(sale.sanad.paymentId, req.paymentId);
    assert.equal(sale.packageId, req.planId); assert.equal(sale.finalAmount, 1234);
    assert.equal(sale.paymentStatus, 'paid'); assert.equal(sale.createdBy, op.uid);
    assert.equal(sale.sanad.activationId, first.activationId); assert.equal(sale.sanad.track, 'engineering');
    assert.equal(await (await import('../sanad/plans/returning')).returningBuyerEligible(db, undefined,
      req.gateway!.conversationId, Date.now() + 1), true, 'a stored paid Sanad sale is eligibility evidence without a subscription ledger');
    assert.equal(sale.channel, 'gateway'); assert.equal(sale.discount, 0); assert.equal(sale.originalPrice, 1234);
    assert.equal(sale.clientPhone, '201000000001'); assert.equal(sale.clientName, 'عميل الاختبار');
    assert.deepEqual((await db.doc(`sanad_activations/${first.activationId}`).get()).data()?.approvedBy,
      { uid: op.uid, name: op.name, atMs: nowMs }, 'admin activation is immediately approved and audited');
    const gatewayRef = db.doc(`gateway_conversations/${req.gateway!.conversationId}`);
    assert.equal((await gatewayRef.get()).data()?.sanad.owner, 'sanad');
    const outbox = await db.collection('sanad_outbox').where('convId', '==', req.convId).get();
    assert(outbox.size > 0); assert(outbox.docs.every(d => d.data().status === 'queued'));
    assert.equal(blockedPurchases, 1, 'real sale core Purchase must hit the network guard and be swallowed');
    done(await activateSanad(deps, req)); assert.equal((await sales(req)).size, 1); assert.equal(blockedPurchases, 1);
    config.plans[0].priceEgp = 1456;
    assert.equal((await saveSanadPlans(db, config, { by: op.uid, nowMs: nowMs + 1 })).ok, true);
    const oldEnd = (await sub(req)).endsAtMs!;
    const renewal = await activateSanad(deps, { ...req, paymentId: await seedPayment(db, nowMs, 1456), activationKey: randomUUID(), nowMs: nowMs + 2 }); done(renewal);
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
    const dry = { ...await request('dry', true), isAdmin: false }; done(await activateSanad(deps, dry));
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

    // Moderator activation waits without a sale, seat, period, paid flag, welcome or Purchase.
    const moderator = { uid: `${prefix}-moderator`, name: 'مشرف الدفع', role: 'moderator' };
    const manual = { ...await request('manual'), by: moderator, isAdmin: false };
    const manualDeps = { ...deps, recordSale: recordSanadSale.bind(null, moderator) };
    const manualId = activationIdFor(manual.convId, manual.activationKey);
    const held = async () => (await db.doc('sanad_seats/engineering').get()).data()?.held;
    const beforeManualSeats = await held(), beforeManualPurchases = blockedPurchases;
    const manualGateway = db.doc(`gateway_conversations/${manual.gateway!.conversationId}`);
    const beforeManualGateway = (await manualGateway.get()).data();
    const waiting = { status: 'awaiting_approval', activationId: manualId };
    assert.deepEqual(await activateSanad(manualDeps, manual), waiting);
    const activation = (await db.doc(`sanad_activations/${manualId}`).get()).data() as Activation;
    assert.equal(activation.status, 'awaiting_approval'); assert.equal(activation.seatTaken, false);
    assert.equal(activation.saleId, null); assert.equal(activation.approvedBy, null); assert.equal(activation.lease, null);
    assert.equal((await sales(manual)).size, 0); assert.equal(await held(), beforeManualSeats);
    assert.equal((await sub(manual)).periods.length, 0); assert.equal((await sub(manual)).status, 'none');
    assert.equal((await sub(manual)).endsAtMs, null); assert.equal((await sub(manual)).seatHeld, false);
    assert.equal((await sub(manual)).pendingActivationAwaiting, true);
    assert.deepEqual((await manualGateway.get()).data(), beforeManualGateway);
    assert.equal((await db.collection('sanad_outbox').where('convId', '==', manual.convId).get()).size, 0);
    assert.equal(blockedPurchases, beforeManualPurchases);
    // Neither retries, a changed caller role, cron nor the sale adapter can bypass review.
    assert.deepEqual(await activateSanad(manualDeps, { ...manual, isAdmin: true }), waiting);
    assert.deepEqual(await resumeActivation(manualDeps, manualId, { nowMs: nowMs + 10, recordSale: manualDeps.recordSale }), waiting);
    await resumeActivations(deps, { nowMs: nowMs + 180_000, budgetMs: 60_000 });
    assert.equal((await db.doc(`sanad_activations/${manualId}`).get()).data()?.status, 'awaiting_approval');
    await assert.rejects(recordSanadSale(moderator, { saleId: `sanad_${manualId}`, activationId: manualId,
      plan: activation.plan, priceEgp: activation.priceEgp!, paymentMethod: activation.paymentMethod,
      gatewayConversationId: activation.gatewayConversationId }), /approval_required/);
    assert.equal((await sales(manual)).size, 0); assert.equal(blockedPurchases, beforeManualPurchases);

    // Only a different admin may approve, even if the requester has since become an admin.
    assert.deepEqual(await reviewActivation(deps, manualId, { decision: 'approve', by: moderator, nowMs }),
      { status: 'refused', reason: 'forbidden' });
    assert.deepEqual(await reviewActivation(deps, manualId, { decision: 'approve', by: { ...moderator, role: 'admin' }, nowMs }),
      { status: 'refused', reason: 'self_approval' });
    assert.equal((await sales(manual)).size, 0); assert.equal(await held(), beforeManualSeats);

    // Capacity is checked at approval; a full track leaves the request unapproved and unsold.
    const full = structuredClone(config); full.seats.engineering = beforeManualSeats;
    await db.doc('sanad_config/plans').set(full);
    assert.deepEqual(await reviewActivation(deps, manualId, { decision: 'approve', by: op, nowMs }),
      { status: 'refused', reason: 'no_seat' });
    assert.equal((await db.doc(`sanad_activations/${manualId}`).get()).data()?.approvedBy, null);
    assert.equal((await sales(manual)).size, 0); assert.equal(await held(), beforeManualSeats);
    await db.doc('sanad_config/plans').set(config);

    // Admin approval consumes the request once and preserves seller/commission and Purchase identity.
    const approvedAtMs = nowMs + 60_000;
    const approvalStarted = Date.now();
    const approved = await reviewActivation(deps, manualId, { decision: 'approve', by: op, nowMs: approvedAtMs }); done(approved);
    const approvalElapsedMs = Date.now() - approvalStarted;
    assert.equal(approved.activationId, manualId); assert.equal(approved.saleId, `sanad_${manualId}`);
    const approvedSales = await sales(manual); assert.equal(approvedSales.size, 1);
    assert.equal(approvedSales.docs[0].data().createdBy, moderator.uid);
    assert.equal(approvedSales.docs[0].data().createdByName, moderator.name);
    assert.deepEqual(approvedSales.docs[0].data().sanad.approvedBy, { uid: op.uid, name: op.name, atMs: approvedAtMs });
    assert.equal((await sub(manual)).periods.length, 1);
    assert.equal((await sub(manual)).pendingActivationAwaiting, false);
    const paidPeriod = (await sub(manual)).periods[0];
    assert(paidPeriod.startMs >= approvedAtMs && paidPeriod.startMs <= approvedAtMs + approvalElapsedMs,
      'D4-05 anchors entitlement to completion on the approval call clock');
    assert.equal(paidPeriod.endMs - paidPeriod.startMs, 30 * 86_400_000);
    assert.equal(await held(), beforeManualSeats + 1); assert.equal(blockedPurchases, beforeManualPurchases + 1);
    done(await reviewActivation(deps, manualId, { decision: 'approve', by: op, nowMs: approvedAtMs + 1 }));
    done(await activateSanad(manualDeps, manual));
    done(await resumeActivation(manualDeps, manualId, { nowMs: approvedAtMs + 2, recordSale: manualDeps.recordSale }));
    assert.equal((await sales(manual)).size, 1); assert.equal((await sub(manual)).periods.length, 1);
    assert.equal((await sub(manual)).periods[0].startMs, paidPeriod.startMs, 'replays preserve the completion anchor');
    assert.equal(await held(), beforeManualSeats + 1); assert.equal(blockedPurchases, beforeManualPurchases + 1);

    // Rejection abandons only this request, releases no seats and can never create a sale.
    const reject = { ...await request('reject'), by: moderator, isAdmin: false };
    const rejectId = activationIdFor(reject.convId, reject.activationKey), beforeRejectSeats = await held();
    assert.equal((await activateSanad(manualDeps, reject)).status, 'awaiting_approval');
    assert.deepEqual(await reviewActivation(deps, rejectId, { decision: 'reject', by: op, nowMs }),
      { status: 'abandoned', activationId: rejectId });
    const rejected = (await db.doc(`sanad_activations/${rejectId}`).get()).data()!;
    assert.equal(rejected.status, 'abandoned'); assert.equal(rejected.seatTaken, false);
    assert.deepEqual(rejected.rejectedBy, { uid: op.uid, name: op.name, atMs: nowMs });
    assert.equal((await sub(reject)).pendingActivationId, null); assert.equal((await sub(reject)).periods.length, 0);
    assert.equal((await sub(reject)).pendingActivationAwaiting, false);
    assert.equal(await held(), beforeRejectSeats); assert.equal((await sales(reject)).size, 0);
    assert.deepEqual(await activateSanad(manualDeps, reject), { status: 'refused', reason: 'abandoned' });
    assert.deepEqual(await reviewActivation(deps, rejectId, { decision: 'approve', by: op, nowMs }),
      { status: 'abandoned', activationId: rejectId });
    assert.equal((await sales(reject)).size, 0); assert.equal(blockedPurchases, beforeManualPurchases + 1);

    // Runtime dry mode also bypasses approval while never booking a sale or seat.
    const dryRuntime = { ...await request('dry-runtime'), isAdmin: false };
    done(await activateSanad({ ...deps, runtime: { ...runtime, dryRun: true } }, dryRuntime));
    assert.equal((await sales(dryRuntime)).size, 0); assert.equal(await held(), beforeRejectSeats);

    // Awaiting renewal + period end: expiry releases the seat and commits its turn without waiting for review.
    const expiringSub = await sub(req), periodEnd = expiringSub.endsAtMs!;
    const paid = expiringSub.periods.filter(p => p.kind === 'new' || p.kind === 'renewal').at(-1)!;
    paid.guarantee!.count = paid.guarantee!.target;
    await db.doc(`sanad_subscriptions/${req.convId}`).set(expiringSub);
    const awaitingRenewal = { ...req, paymentId: await seedPayment(db, periodEnd - 60_000, 1456), activationKey: randomUUID(), by: moderator, isAdmin: false, nowMs: periodEnd - 60_000 };
    const awaitingRenewalId = activationIdFor(req.convId, awaitingRenewal.activationKey);
    const beforeExpirySales = (await sales(req)).size, beforeExpirySeats = await held(), beforeExpiryPurchases = blockedPurchases;
    assert.equal((await activateSanad(manualDeps, awaitingRenewal)).status, 'awaiting_approval');
    await expireDueSubscriptions(deps, { nowMs: periodEnd + 1, budgetMs: 60_000 });
    const expired = await sub(req);
    assert.equal(expired.status, 'expired'); assert.equal(expired.seatHeld, false);
    assert.equal(expired.pendingActivationId, awaitingRenewalId); assert.equal(expired.pendingActivationAwaiting, true);
    assert.equal(expired.expiryTurnPending, false);
    assert.equal((await db.doc(`sanad_conversations/${req.convId}`).get()).data()!.state.stage, 'paywall');
    assert.equal(await held(), beforeExpirySeats - 1);

    // Approval after subscription changed: the frozen renewal is refused before any sale or seat reservation.
    assert.deepEqual(await reviewActivation(deps, awaitingRenewalId, { decision: 'approve', by: op, nowMs: periodEnd + 2 }),
      { status: 'refused', reason: 'subscription_changed' });
    assert.equal((await sales(req)).size, beforeExpirySales); assert.equal(blockedPurchases, beforeExpiryPurchases);
    assert.equal(await held(), beforeExpirySeats - 1); assert.deepEqual(await sub(req), expired);
    assert.equal((await db.doc(`sanad_activations/${awaitingRenewalId}`).get()).data()?.status, 'awaiting_approval');
    await reviewActivation(deps, awaitingRenewalId, { decision: 'reject', by: op, nowMs: periodEnd + 3 });

    // Unanswered requests lapse after 24 h from creation, even if updated more recently.
    const lapse = { ...await request('lapse'), by: moderator, isAdmin: false };
    const lapseId = activationIdFor(lapse.convId, lapse.activationKey), lapseAtMs = lapse.nowMs + 86_400_000;
    const beforeLapseSeats = await held(), beforeLapsePurchases = blockedPurchases;
    assert.equal((await activateSanad(manualDeps, lapse)).status, 'awaiting_approval');
    const lapseRef = db.doc(`sanad_activations/${lapseId}`);
    await lapseRef.update({ updatedAtMs: lapseAtMs - 1 });
    await resumeActivations(deps, { nowMs: lapseAtMs - 1, budgetMs: 60_000 });
    assert.equal((await lapseRef.get()).data()?.status, 'awaiting_approval');
    const lapsedCounts = await resumeActivations(deps, { nowMs: lapseAtMs + 1, budgetMs: 60_000 });
    assert(lapsedCounts.abandoned >= 1);
    const lapsed = (await lapseRef.get()).data() as Activation;
    assert.equal(lapsed.status, 'abandoned'); assert.equal(lapsed.abandonedReason, 'approval_lapsed');
    assert.equal(lapsed.seatTaken, false); assert.equal(lapsed.saleId, null); assert.equal(lapsed.lease, null);
    assert.equal((await sub(lapse)).pendingActivationId, null); assert.equal((await sub(lapse)).pendingActivationAwaiting, false);
    assert.equal((await sub(lapse)).activationNotice, 'approval_lapsed'); assert.equal((await sub(lapse)).periods.length, 0);
    assert.equal(await held(), beforeLapseSeats); assert.equal((await sales(lapse)).size, 0);
    assert.equal(blockedPurchases, beforeLapsePurchases);
    assert.deepEqual(await reviewActivation(deps, lapseId, { decision: 'approve', by: op, nowMs: lapseAtMs + 2 }),
      { status: 'abandoned', activationId: lapseId, reason: 'approval_lapsed' });
    const freshLapseRequest = { ...lapse, activationKey: randomUUID(), nowMs: lapseAtMs + 3 };
    assert.equal((await activateSanad(manualDeps, freshLapseRequest)).status, 'awaiting_approval');
    assert.equal((await sub(lapse)).activationNotice, null);
    // A stale request cannot clear a replacement activation's pointer or awaiting flag.
    await db.doc(`sanad_subscriptions/${lapse.convId}`).update({ pendingActivationId: 'replacement-activation', pendingActivationAwaiting: false });
    await resumeActivations(deps, { nowMs: freshLapseRequest.nowMs + 86_400_000, budgetMs: 60_000 });
    assert.equal((await sub(lapse)).pendingActivationId, 'replacement-activation');
    assert.equal((await sub(lapse)).pendingActivationAwaiting, false); assert.equal((await sub(lapse)).activationNotice, null);
    assert.equal(await held(), beforeLapseSeats); assert.equal((await sales(lapse)).size, 0);
    console.log('✓ Real Sanad sale core, guarded Purchase, configured renewal price, idempotency, CV sale, dry/unpriced and retry');
    console.log('✓ Moderator approval barrier, independent admin, once-only approved sale/Purchase, rejection and dry bypass');
    console.log('✓ Awaiting renewal expiry, changed-subscription refusal, 24-hour approval lapse and replacement pointer fencing');
  } finally { globalThis.fetch = guardedFetch; await db.terminate(); await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
