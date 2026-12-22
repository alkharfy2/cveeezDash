import { seedPayment } from './sanad-payment-fixture';
import assert from 'node:assert/strict';
import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { activateSanad, activationIdFor, resumeActivations, saleMatchesActivation, type Activation, type ActivationRequest, type SaleInput } from '../sanad/plans/activate';
import { DEFAULT_SANAD_PLANS, boundedPlansAuditBefore, readSanadPlansWithStatus, saveSanadPlans } from '../sanad/plans/config';
import { expireDueSubscriptions } from '../sanad/plans/expire';
import { emptySubscription, DAY_MS, MAX_PERIODS } from '../sanad/plans/subscription';
import type { Subscription } from '../sanad/plans/types';
import { returningBuyerEligible } from '../sanad/plans/returning';
import { activePlans } from '../sanad/plans/presentation';
import { conversationIdFor } from '../sanad/funnel/ids';
import { memoryBlobStore } from '../sanad/storage/blob-store';

export async function stage5bPlansCases(db: Firestore) {
  const now = 1_800_000_000_000, session = 'synthetic-plans-p3';
  const env = { NODE_ENV: 'test', SANAD_ID_PEPPER: 'synthetic-plans-p3-pepper-'.repeat(3), SANAD_GATEWAY_SESSIONS: session };
  let serial = 0, sales = 0, notices = 0;
  const deps = { db, env, runtime: { enabled: false, killed: false, dryRun: false }, blobStore: memoryBlobStore(),
    adminIds: async () => ['synthetic-owner'], bell: async () => { notices++; }, push: async () => {},
    alertOwner: async () => ({ ok: true as const }),
    recordSale: async (input: SaleInput) => {
      sales++;
      await db.doc(`sales/${input.saleId}`).set(sale(input.activationId, input.plan.id, input.priceEgp, input.gatewayConversationId));
      return { saleId: input.saleId };
    } };
  function sale(id: string, planId = 'sanad_eng_30d', amount = 990, conversationId: string | null = null) {
    return { sanad: { activationId: id, planId }, packageId: planId, finalAmount: amount,
      conversationId, paymentStatus: 'paid', currency: 'EGP' };
  }
  async function request(price = 990): Promise<ActivationRequest> {
    const gatewayId = `${session}__synthetic-${++serial}`;
    await db.doc(`gateway_conversations/${gatewayId}`).set({ channelNumberId: session,
      clientLid: '700001@lid', sanad: { owner: 'human', seq: 1 } });
    return { transport: 'gateway', convId: conversationIdFor('gateway', gatewayId, env),
      gateway: { conversationId: gatewayId, session, chatKey: gatewayId, numberKey: 'gw-lid:700001' },
      paymentId: await seedPayment(db, now, price), activationKey: `synthetic-key-${serial}`, planId: 'sanad_eng_30d', paymentMethod: 'other',
      by: { uid: 'synthetic-staff', name: null }, test: false, isAdmin: true, nowMs: now };
  }
  const subscription = async (req: ActivationRequest) => (await db.doc(`sanad_subscriptions/${req.convId}`).get()).data() as Subscription;
  const idFor = (req: ActivationRequest) => activationIdFor(req.convId, req.activationKey);
  await db.doc('sanad_config/plans').set(DEFAULT_SANAD_PLANS);
  await db.doc('sanad_seats/engineering').set({ held: 0 });
  const first = await request();
  assert.deepEqual(await activateSanad(deps, { ...first, planId: 'sanad_eng_30d_returning' }),
    { status: 'refused', reason: 'returning_not_eligible' });
  for (const planId of ['sanad_eng_30d_founders', 'sanad_eng_90d'])
    assert.deepEqual(await activateSanad(deps, { ...first, planId }), { status: 'refused', reason: 'plan_unavailable' });
  assert.equal(sales, 0);
  assert(!activePlans(DEFAULT_SANAD_PLANS, false, false).some(p => p.returning));
  assert(activePlans(DEFAULT_SANAD_PLANS, false, true).some(p => p.returning));
  assert.equal((await activateSanad(deps, first)).status, 'pending');
  const paid = await subscription(first);
  await db.doc(`sanad_subscriptions/${first.convId}`).set({ ...paid, pendingActivationId: null });
  const renewal = { ...first, paymentId: await seedPayment(db, now + DAY_MS, 750), activationKey: 'synthetic-renewal', planId: 'sanad_eng_30d_returning', nowMs: now + DAY_MS };
  assert.equal((await activateSanad(deps, renewal)).status, 'pending');
  assert.equal((await subscription(first)).periods.at(-1)!.priceEgp, 750);
  assert.equal((await subscription(first)).periods.at(-1)!.kind, 'renewal');
  const earlier = await request(750);
  await db.doc(`sanad_subscriptions/${earlier.convId}`).set({ ...paid, convId: earlier.convId, status: 'expired',
    pendingActivationId: null, seatHeld: false, periods: paid.periods.map(p => ({ ...p, startMs: now - 40 * DAY_MS, endMs: now - 10 * DAY_MS })) });
  assert.equal((await activateSanad(deps, { ...earlier, planId: renewal.planId })).status, 'pending');
  assert.equal((await subscription(earlier)).periods.at(-1)!.priceEgp, 750);
  assert.equal(await returningBuyerEligible(db, { ...paid, test: true }, null, now + DAY_MS), false);

  // #122: the one-week trial sells once, only to a customer with no paid period; its days wait for the first list.
  const week = { id: 'sanad_eng_7d', track: 'engineering' as const, labelAr: 'سند مهندسين – أسبوع تجربة', priceEgp: 250, durationDays: 7,
    returning: false, active: true, trial: { jobs: 7, maxExtensions: 1 } };
  const weekConfig = { ...structuredClone(DEFAULT_SANAD_PLANS), plans: [...structuredClone(DEFAULT_SANAD_PLANS.plans), week] };
  await db.doc('sanad_config/plans').set(weekConfig);
  const trial = { ...await request(250), planId: week.id };
  assert.equal((await activateSanad(deps, trial)).status, 'pending');
  const onTrial = await subscription(trial);
  assert.equal(onTrial.periods[0].daysFromFirstList, 7); assert.equal(onTrial.periods[0].guarantee!.target, 7);
  assert(onTrial.endsAtMs! >= now + 14 * DAY_MS && onTrial.endsAtMs! < now + 14 * DAY_MS + 60_000);
  await db.doc(`sanad_subscriptions/${trial.convId}`).set({ ...onTrial, pendingActivationId: null });
  assert.deepEqual(await activateSanad(deps, { ...trial, paymentId: await seedPayment(db, now + DAY_MS, 250), activationKey: 'synthetic-second-week',
    nowMs: now + DAY_MS }), { status: 'refused', reason: 'trial_used' });
  assert.deepEqual(activePlans(weekConfig, false, false).filter(p => p.id === week.id).length, 1);
  assert(!activePlans(weekConfig, false, true).some(p => p.id === week.id)); assert(activePlans(weekConfig, true).some(p => p.id === week.id));
  // Its week ends with fewer than seven listed jobs: one more week, then it really expires.
  const ended = now + 8 * DAY_MS;
  await db.doc(`sanad_subscriptions/${trial.convId}`).set({ ...onTrial, pendingActivationId: null, endsAtMs: ended,
    periods: [{ ...onTrial.periods[0], startMs: now + DAY_MS, endMs: ended }] });
  await expireDueSubscriptions(deps, { nowMs: ended, budgetMs: 60_000 });
  assert.equal((await subscription(trial)).endsAtMs, ended + 7 * DAY_MS); assert.equal((await subscription(trial)).status, 'active');
  await expireDueSubscriptions(deps, { nowMs: ended + 7 * DAY_MS, budgetMs: 60_000 });
  assert.equal((await subscription(trial)).status, 'expired');
  await db.doc('sanad_config/plans').set(DEFAULT_SANAD_PLANS);

  // A corrupt custom config cannot silently sell defaults; the repaired audit preserves its real prior values.
  const corrupt = { ...structuredClone(DEFAULT_SANAD_PLANS), seats: { engineering: 3, accounting: 4 } };
  corrupt.plans[0].priceEgp = 2345;
  const raw = { ...corrupt, guarantee: { ...corrupt.guarantee, extendStepDays: 'corrupt' } };
  await db.doc('sanad_config/plans').set(raw);
  const configStatus = await readSanadPlansWithStatus(db);
  assert.equal(configStatus.valid, false); assert.equal(configStatus.defaultsUsed, false);
  assert.deepEqual(activePlans(configStatus.config, false), []);
  assert.deepEqual(await activateSanad(deps, await request()), { status: 'refused', reason: 'plans_config_invalid' });
  assert.equal((await saveSanadPlans(db, corrupt, { by: 'synthetic-repair', nowMs: now })).ok, true);
  const audits = await db.collection('sanad_config_audit').where('by', '==', 'synthetic-repair').get();
  assert.deepEqual(audits.docs.at(-1)!.data().before, raw);
  assert.deepEqual(boundedPlansAuditBefore({ value: 'x'.repeat(100_000) }),
    { truncated: true, originalBytes: 100012, jsonPrefix: JSON.stringify({ value: 'x'.repeat(100_000) }).slice(0, 8000) });
  await db.doc('sanad_config/plans').set(DEFAULT_SANAD_PLANS);

  async function stalled(reason: 'sale' | 'missing' | 'changed' | 'transient' | 'delayed') {
    const req = await request(), id = idFor(req), base = emptySubscription({ convId: req.convId, transport: 'gateway',
      gatewayConversationId: req.gateway!.conversationId, session, sim: null, test: false }, now);
    if (reason !== 'missing') await db.doc(`sanad_subscriptions/${req.convId}`).set({ ...base,
      pendingActivationId: reason === 'changed' ? 'another-activation' : id });
    const a: Activation = { activationId: id, convId: req.convId, transport: 'gateway', gatewayConversationId: req.gateway!.conversationId,
      session, planId: req.planId, plan: DEFAULT_SANAD_PLANS.plans[0], priceEgp: 990, paymentMethod: 'other', by: req.by,
      test: false, kind: 'new', seatTaken: false, status: reason === 'sale' ? 'reserved' : 'sale_recorded', saleId: `sanad_${id}`,
      lease: null, createdAtMs: now - 3 * DAY_MS, updatedAtMs: now - 3 * DAY_MS, guaranteeTarget: 30 };
    const matching = sale(id, req.planId, 990, req.gateway!.conversationId);
    assert.equal(saleMatchesActivation(matching, a), true);
    for (const patch of [{ finalAmount: 1 }, { packageId: 'sanad_other' },
      { sanad: { activationId: 'wrong', planId: a.planId } }, { sanad: { activationId: id, planId: 'sanad_other' } }])
      assert.equal(saleMatchesActivation({ ...matching, ...patch }, a), false);
    await db.doc(`sanad_activations/${id}`).set(a);
    await db.doc(`sales/sanad_${id}`).set({ ...sale(id, req.planId, reason === 'sale' ? 1 : 990, req.gateway!.conversationId),
      createdAt: Timestamp.fromMillis(now - 3 * DAY_MS) });
    return { req, id, base };
  }
  const wrong = await stalled('sale'), missing = await stalled('missing'), changed = await stalled('changed');
  const delayed = await stalled('delayed');
  const beforeAlerts = notices;
  await resumeActivations(deps, { nowMs: now, budgetMs: 60_000 });
  for (const [fixture, reason] of [[wrong, 'sale_mismatch'], [missing, 'subscription_missing'], [changed, 'subscription_changed']] as const) {
    const a = (await db.doc(`sanad_activations/${fixture.id}`).get()).data()!;
    assert.equal(a.status, 'needs_review'); assert.equal(a.reviewReason, reason);
    assert((await db.doc(`sales/sanad_${fixture.id}`).get()).exists, 'financial evidence preserved');
  }
  assert.equal(notices - beforeAlerts, 3);
  await resumeActivations(deps, { nowMs: now + 180_000, budgetMs: 60_000 });
  assert.equal(notices - beforeAlerts, 3, 'review alerts are deduplicated');
  const delayedPeriod = (await subscription(delayed.req)).periods[0];
  assert(delayedPeriod.startMs >= now); assert.equal(delayedPeriod.endMs - delayedPeriod.startMs, 30 * DAY_MS);

  // A failed Firestore attempt remains resumable even when old; no unknown I/O failure is classified as permanent.
  const transient = await stalled('transient');
  let transactionAttempts = 0;
  const flaky = new Proxy(db, { get(target, key) {
    if (key === 'runTransaction') return async (fn: (tx: Transaction) => Promise<unknown>) => {
      if (++transactionAttempts === 2) throw new Error('synthetic transient outage');
      return target.runTransaction(fn);
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  await assert.rejects(activateSanad({ ...deps, db: flaky }, transient.req), /synthetic transient outage/);
  assert.equal((await db.doc(`sanad_activations/${transient.id}`).get()).data()!.status, 'sale_recorded');
  await resumeActivations(deps, { nowMs: now + 180_000, budgetMs: 60_000 });
  assert.equal((await db.doc(`sanad_activations/${transient.id}`).get()).data()!.status, 'subscribed');

  // Expiry running more than one whole extension interval late still grants all seven days, exactly once.
  const extension = await request(), endsAt = now - 10 * DAY_MS;
  await db.doc(`sanad_subscriptions/${extension.convId}`).set({ ...paid, convId: extension.convId,
    pendingActivationId: null, endsAtMs: endsAt,
    periods: paid.periods.map(p => ({ ...p, startMs: now - 40 * DAY_MS, endMs: endsAt })), flags: {} });
  await expireDueSubscriptions(deps, { nowMs: now, budgetMs: 60_000 });
  const extended = await subscription(extension);
  assert.equal(extended.endsAtMs, now + 7 * DAY_MS); assert.equal(extended.periods.at(-1)!.startMs, now);
  assert.equal(extended.flags.guaranteeExtensions, 1);
  await expireDueSubscriptions(deps, { nowMs: now + 1, budgetMs: 60_000 });
  assert.equal((await subscription(extension)).flags.guaranteeExtensions, 1);
  const full = await request();
  await db.doc(`sanad_subscriptions/${full.convId}`).set({ ...paid, convId: full.convId, gatewayConversationId: null,
    pendingActivationId: null, endsAtMs: endsAt, periods: Array(MAX_PERIODS).fill(paid.periods[0]), flags: {} });
  await expireDueSubscriptions(deps, { nowMs: now, budgetMs: 60_000 });
  assert.equal((await subscription(full)).status, 'expired');
  assert.equal((await subscription(full)).flags.guaranteeExtensions, undefined, 'no extension counted when none granted');
}
