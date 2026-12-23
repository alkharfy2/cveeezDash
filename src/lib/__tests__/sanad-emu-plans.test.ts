import './sanad-test-guard';
import { seedPayment } from './sanad-payment-fixture';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import type { ActivationRequest, ActivationResult } from '../sanad/plans/activate';
import type { Subscription } from '../sanad/plans/types';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped plans: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: 'demo-sanad' }), db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  const { activateSanad, activationIdFor, resumeActivations } = await import('../sanad/plans/activate');
  const { expireDueSubscriptions, endSubscriptionNow, deliverExpiryTurn } = await import('../sanad/plans/expire');
  const { DEFAULT_SANAD_PLANS, saveSanadPlans, readSanadPlans } = await import('../sanad/plans/config');
  const { recordGuaranteeProgress, extendSubscription, addToWaitlist, removeFromWaitlist, listWaitlist, seatUsage } = await import('../sanad/plans/store');
  const { memoryBlobStore } = await import('../sanad/storage/blob-store');
  const { conversationIdFor, simChatKey, simNumberKey } = await import('../sanad/funnel/ids');
  const { initialFunnelState } = await import('../sanad/funnel/engine');
  const { commitTurn, acquireLease, StaleSubscriptionExpiry, StaleSubscriptionActivation, releaseLease } = await import('../sanad/funnel/store');
  const copy = await import('../sanad/funnel/copy');
  const prefix = `plans-${randomUUID().slice(0, 8)}`, session = prefix, now = Date.now();
  let clock = now, count = 0, saleCalls = 0, failSale = false;
  const env = { NODE_ENV: 'test', SANAD_ID_PEPPER: 'plans-emulator-test-pepper-'.repeat(3), SANAD_GATEWAY_SESSIONS: session };
  process.env.SANAD_GATEWAY_SESSIONS = session;
  const runtime = { enabled: true, killed: false, dryRun: false };
  const deps = { db, env, runtime, blobStore: memoryBlobStore(), moderatorActive: async () => true,
    async recordSale(input: import('../sanad/plans/activate').SaleInput) {
      saleCalls++; if (failSale) throw new Error('fake failure');
      await db.doc(`sales/${input.saleId}`).set({ sanad: { activationId: input.activationId, planId: input.plan.id }, packageId: input.plan.id, finalAmount: input.priceEgp,
        paymentStatus: 'paid', currency: 'EGP', conversationId: input.gatewayConversationId, testFixture: true });
      return { saleId: input.saleId };
    } };
  const refs: string[] = [];
  const sub = async (r: ActivationRequest) => (await db.doc(`sanad_subscriptions/${r.convId}`).get()).data() as Subscription;
  const held = async () => (await db.doc('sanad_seats/engineering').get()).data()?.held ?? 0;
  async function request(test = false, planId = 'sanad_eng_30d'): Promise<ActivationRequest> {
    const id = `${prefix}-${++count}`, gatewayId = `${session}__2010000${String(count).padStart(5, '0')}`;
    if (test) {
      const sim = { staffUid: prefix, label: id, chatKey: simChatKey(prefix, id), numberKey: simNumberKey(prefix, id) };
      const convId = conversationIdFor('sim', sim.chatKey, env); refs.push(convId);
      return { transport: 'sim', convId, sim, activationKey: randomUUID(), planId, paymentId: null, paymentMethod: null, by: { uid: prefix, name: null }, test, nowMs: ++clock };
    }
    await db.doc(`gateway_conversations/${gatewayId}`).set({ channelNumberId: session, clientPhone: `2010000${String(count).padStart(5, '0')}`,
      sanad: { owner: 'human', reason: 'ad_lead', seq: 3, protected: false, kept: 'value' }, escalated: true, escalationReason: 'sanad:subscribe' });
    const gateway = { conversationId: gatewayId, session, chatKey: gatewayId, numberKey: `gw:2010000${String(count).padStart(5, '0')}` };
    const convId = conversationIdFor('gateway', gateway.chatKey, env); refs.push(convId);
    const price = (await readSanadPlans(db)).plans.find(p => p.id === planId)!.priceEgp!;
    return { transport: 'gateway', convId, gateway, paymentId: await seedPayment(db, clock, price), activationKey: randomUUID(), planId, paymentMethod: 'other', by: { uid: prefix, name: null }, test, nowMs: ++clock, isAdmin: true };
  }
  async function config(cap = 20) {
    const c = structuredClone(DEFAULT_SANAD_PLANS); c.seats.engineering = cap;
    await db.doc('sanad_config/plans').set(c); return c;
  }
  async function cleanup() {
    for (const convId of refs) {
      const s = (await db.doc(`sanad_subscriptions/${convId}`).get()).data() as Subscription | undefined;
      if (s?.status === 'active' && !s.pendingActivationId) await endSubscriptionNow(deps, convId, { by: prefix, nowMs: ++clock });
    }
  }
  function done(r: ActivationResult): asserts r is Extract<ActivationResult, { status: 'done' }> { assert.equal(r.status, 'done'); }
  try {
    await db.doc(`sanad_gateway_sessions/${session}`).set({ mode: 'transfer_only' });
    await db.doc('sanad_seats/engineering').set({ held: 0 }); await db.doc('sanad_seats/accounting').set({ held: 0 });
    const initial = await config();
    const removed = structuredClone(initial); removed.plans.pop();
    assert.equal((await saveSanadPlans(db, removed, { by: prefix, nowMs: ++clock })).ok, false);
    const retracked = structuredClone(initial); retracked.plans[0].track = 'accounting';
    assert.equal((await saveSanadPlans(db, retracked, { by: prefix, nowMs: ++clock })).ok, false);
    initial.plans[0].priceEgp = 1234;
    assert.equal((await saveSanadPlans(db, initial, { by: prefix, nowMs: ++clock })).ok, true);
    const audits = await db.collection('sanad_config_audit').where('by', '==', prefix).get();
    assert.equal(audits.size, 1); assert.equal(audits.docs[0].data().before.plans[0].priceEgp, 990);
    assert.equal((await readSanadPlans(db)).plans[0].priceEgp, 1234);
    // Dec 17 tracks: a stored eng/acc-only doc (production) reads with the new tracks inherited at the accounting
    // price; saving that view stores them; an old tab that omits them is refused instead of re-adding them at
    // 990/750 over a price staff set since.
    {
      const keep = (await db.doc('sanad_config/plans').get()).data();
      const engAcc = structuredClone(DEFAULT_SANAD_PLANS);
      engAcc.plans = engAcc.plans.filter(p => p.track === 'engineering' || p.track === 'accounting');
      engAcc.plans.forEach(p => { if (p.track === 'accounting') p.priceEgp = p.returning ? 750 : 990; });
      await db.doc('sanad_config/plans').set(engAcc);
      const view = await readSanadPlans(db);
      assert.deepEqual(view.plans.filter(p => p.track === 'sales').map(p => [p.priceEgp, p.active]), [[990, true], [750, true]]);
      view.plans.find(p => p.id === 'sanad_sales_30d')!.priceEgp = 1200;
      const by = `${prefix}-inherit`;
      assert.equal((await saveSanadPlans(db, view, { by, nowMs: ++clock })).ok, true);
      assert.equal(((await db.doc('sanad_config/plans').get()).data()!.plans as unknown[]).length, view.plans.length, 'inherited plans are stored');
      const oldTab = await saveSanadPlans(db, engAcc, { by, nowMs: ++clock });
      assert.equal(oldTab.ok, false);
      assert.ok(!oldTab.ok && oldTab.errors.some(e => e.includes('sanad_sales_30d') && e.includes('cannot be deleted')), JSON.stringify(oldTab));
      assert.equal((await readSanadPlans(db)).plans.find(p => p.id === 'sanad_sales_30d')!.priceEgp, 1200, 'refused save leaves the staff price');
      await db.doc('sanad_config/plans').set(keep!);
    }
    // #140: a tab opened before the payment methods existed sends no such key; only an explicit [] deletes them.
    {
      const keep = (await db.doc('sanad_config/plans').get()).data()!, by = `${prefix}-methods`;
      const methods = [{ id: 'instapay' as const, labelAr: 'إنستاباي', textAr: 'حوّل {amount} على test@instapay' },
        { id: 'vodafone_cash' as const, labelAr: 'فودافون كاش', textAr: 'حوّل {amount} على 01000000000' }];
      const view = await readSanadPlans(db), { paymentMethods: _none, ...oldTab } = view;
      const stored = async () => (await db.doc('sanad_config/plans').get()).data()!.paymentMethods;
      assert.equal((await saveSanadPlans(db, { ...view, paymentMethods: methods }, { by, nowMs: ++clock })).ok, true);
      assert.deepEqual(await stored(), methods);
      const kept = await saveSanadPlans(db, { ...oldTab, paymentInstructionsAr: 'نص قديم' }, { by, nowMs: ++clock });
      assert(kept.ok); assert.deepEqual(kept.config.paymentMethods, methods); assert.deepEqual(await stored(), methods);
      assert.equal((await readSanadPlans(db)).paymentInstructionsAr, 'نص قديم', 'the rest of the old tab is saved');
      // Another field of the stored document is unreadable: the repair still keeps the accounts.
      await db.doc('sanad_config/plans').update({ seats: 'corrupt' });
      assert.equal((await saveSanadPlans(db, oldTab, { by, nowMs: ++clock })).ok, true); assert.deepEqual(await stored(), methods);
      assert.equal((await saveSanadPlans(db, { ...view, paymentMethods: [] }, { by, nowMs: ++clock })).ok, true);
      assert.deepEqual(await stored(), []);
      const log = (await db.collection('sanad_config_audit').where('by', '==', by).get()).docs.map(d => d.data()).sort((a, b) => a.atMs - b.atMs);
      assert.deepEqual(log.map(a => [a.before.paymentMethods ?? [], a.after.paymentMethods]), [[[], methods], [methods, methods], [methods, methods], [methods, []]],
        'the audit can give deleted accounts back');
      await db.doc('sanad_config/plans').set(keep);
    }

    const r = await request();
    const wait = { convId: r.convId, track: 'engineering' as const, gatewayConversationId: r.gateway!.conversationId,
      session, by: prefix, atMs: ++clock };
    await addToWaitlist(db, wait); await addToWaitlist(db, { ...wait, atMs: ++clock });
    assert.equal((await listWaitlist(db, 500)).find(w => w.convId === r.convId)?.atMs, wait.atMs);
    const calls = saleCalls, first = await activateSanad(deps, r); done(first);
    const again = await activateSanad(deps, r); done(again); assert.equal(saleCalls, calls + 1);
    assert.equal((await sub(r)).periods.length, 1); assert.equal((await sub(r)).periods[0].priceEgp, 1234);
    assert.equal((await db.doc(`sanad_waitlist/${r.convId}`).get()).data()!.status, 'activated');
    const gateway = (await db.doc(`gateway_conversations/${r.gateway!.conversationId}`).get()).data()!;
    assert.equal(gateway.sanad.owner, 'sanad'); assert.equal(gateway.sanad.reason, 'activated'); assert.equal(gateway.sanad.seq, 4);
    assert.equal(gateway.sanad.protected, true); assert.equal(gateway.sanad.handoff, null); assert.equal(gateway.sanad.kept, 'value');
    assert.equal(gateway.escalated, false); assert.equal(gateway.escalationReason, undefined);
    const outbox = await db.collection('sanad_outbox').where('convId', '==', r.convId).get();
    assert.equal(outbox.docs.filter(d => d.data().text === copy.ACTIVATED).length, 1);
    assert(outbox.docs.every(d => d.data().status === 'queued'));
    const concurrent = await request(), beforeConcurrent = saleCalls;
    const pair = await Promise.all([activateSanad(deps, concurrent), activateSanad(deps, concurrent)]);
    assert(pair.some(v => v.status === 'done')); assert.equal(saleCalls, beforeConcurrent + 1);
    done(await activateSanad(deps, concurrent)); assert.equal((await sub(concurrent)).periods.length, 1);
    const concurrentOutbox = await db.collection('sanad_outbox').where('convId', '==', concurrent.convId).get();
    assert.equal(concurrentOutbox.docs.filter(d => d.data().text === copy.ACTIVATED).length, 1);
    const oldEnd = (await sub(r)).endsAtMs!, beforeHeld = await held();
    clock = Math.max(clock, (await sub(r)).periods[0].startMs + 1);
    const renewal = await activateSanad(deps, { ...r, paymentId: await seedPayment(db, clock, 750), activationKey: randomUUID(), nowMs: ++clock, planId: 'sanad_eng_30d_returning' });
    done(renewal); assert.equal(renewal.kind, 'renewal'); assert.equal(renewal.subscription.endsAtMs, oldEnd + 30 * 86_400_000);
    assert.equal(await held(), beforeHeld);
    await cleanup(); assert.equal(await held(), 0);

    await config(1); const a = await request(), b = await request();
    const race = await Promise.all([activateSanad(deps, a), activateSanad(deps, b)]);
    assert.equal(race.filter(v => v.status === 'done').length, 1);
    assert.deepEqual(race.filter(v => v.status === 'refused'), [{ status: 'refused', reason: 'no_seat' }]);
    assert.equal(await held(), 1); assert.equal((await seatUsage(db)).engineering.cap, 1);
    await cleanup(); assert.equal(await held(), 0); await config();

    // Different conversations compete for one receipt.
    const left = await request(), right = await request();
    const shared = await Promise.all([left, { ...right, paymentId: left.paymentId }].map(req => activateSanad(deps, req)));
    assert.equal(shared.filter(r => r.status === 'done').length, 1);
    assert.deepEqual(shared.filter(r => r.status === 'refused'), [{ status: 'refused', reason: 'payment_already_linked' }]);
    const winner = shared.find(r => r.status === 'done')!;
    assert.equal((await db.doc(`sms_payments/${left.paymentId}`).get()).data()?.matchedTaskId, `sanad_${winner.activationId}`);
    await cleanup();
    // Paid engineering kits never count. The stored target survives config edits.
    const g = await request(); done(await activateSanad(deps, g)); const paidEnd = (await sub(g)).endsAtMs!;
    await recordGuaranteeProgress(db, g.convId, { kind: 'kit_delivered', atMs: (await sub(g)).periods[0].startMs + 1 });
    assert.equal((await sub(g)).periods[0].guarantee!.count, 0);
    const ext = await expireDueSubscriptions(deps, { nowMs: paidEnd + 1, budgetMs: 60_000 }); assert(ext.extended >= 1);
    assert.equal((await sub(g)).periods.at(-1)!.kind, 'extension_guarantee'); assert.equal(await held(), 1);
    const duringExtension = paidEnd + 2;
    for (let i = 0; i < 30; i++) await recordGuaranteeProgress(db, g.convId, { kind: 'email_send', atMs: duringExtension });
    const beforeExpiryOutbox = (await db.collection('sanad_outbox').where('convId', '==', g.convId).get()).size;
    await expireDueSubscriptions(deps, { nowMs: (await sub(g)).endsAtMs! + 1, budgetMs: 60_000 });
    assert.equal((await sub(g)).status, 'expired'); assert.equal(await held(), 0);
    assert.equal((await db.doc(`sanad_conversations/${g.convId}`).get()).data()!.state.stage, 'paywall');
    assert.equal((await db.collection('sanad_outbox').where('convId', '==', g.convId).get()).size, beforeExpiryOutbox);

    const accountingConfig = await config(); accountingConfig.plans[2].priceEgp = 222;
    await db.doc('sanad_config/plans').set(accountingConfig);
    const acc = await request(false, 'sanad_acc_30d'); done(await activateSanad(deps, acc));
    // D4-05: progress happens after entitlement completion, not after the activation request.
    const accStart = (await sub(acc)).periods[0].startMs;
    await recordGuaranteeProgress(db, acc.convId, { kind: 'kit_delivered', atMs: accStart - 1 });
    assert.equal((await sub(acc)).periods[0].guarantee!.count, 0, 'pre-entitlement events never count');
    await recordGuaranteeProgress(db, acc.convId, { kind: 'kit_delivered', atMs: accStart + 1 });
    assert.equal((await sub(acc)).periods[0].guarantee!.count, 1);
    for (let i = 0; i < 15; i++) await recordGuaranteeProgress(db, acc.convId, { kind: 'approved_send', atMs: accStart + 1 });
    assert.equal((await sub(acc)).flags.guarantee2, 'due');
    await extendSubscription(db, acc.convId, { kind: 'guarantee2', by: prefix, nowMs: ++clock });
    assert.equal((await sub(acc)).flags.guarantee2, 'granted'); assert.equal((await sub(acc)).periods.at(-1)!.endMs - (await sub(acc)).periods.at(-1)!.startMs, 30 * 86_400_000);
    await assert.rejects(extendSubscription(db, acc.convId, { kind: 'guarantee2', by: prefix, nowMs: ++clock }), /guarantee2_not_due/);
    await cleanup();

    const sim = await request(true), beforeTestSales = saleCalls;
    done(await activateSanad(deps, sim)); assert.equal(saleCalls, beforeTestSales); assert.equal(await held(), 0);
    assert.equal((await sub(sim)).periods[0].guarantee, null);
    await expireDueSubscriptions(deps, { nowMs: (await sub(sim)).endsAtMs! + 1, budgetMs: 60_000 });
    assert.equal((await sub(sim)).status, 'expired'); assert.equal((await sub(sim)).periods.length, 1);
    const transcript = await db.collection(`sanad_conversations/${sim.convId}/messages`).get();
    assert.equal(transcript.docs.filter(d => d.data().text === copy.ACTIVATED).length, 1);
    assert(!transcript.docs.some(d => String(d.data().text).includes('اشتراكك في سند خلص')));

    const failed = await request(); failSale = true;
    assert.deepEqual(await activateSanad(deps, failed), { status: 'refused', reason: 'sale_failed', detail: 'fake failure' });
    assert.equal(await held(), 1); assert.equal((await sub(failed)).status, 'none'); failSale = false;
    done(await activateSanad(deps, failed)); assert.equal(await held(), 1); await cleanup();

    const pending = await request();
    const disabled = { ...deps, runtime: { ...runtime, enabled: false } };
    const pendingResult = await activateSanad(disabled, pending); assert.equal(pendingResult.status, 'pending');
    const resumeSales = saleCalls;
    await resumeActivations(deps, { nowMs: pending.nowMs + 180_000, budgetMs: 60_000 });
    assert.equal((await db.doc(`sanad_activations/${activationIdFor(pending.convId, pending.activationKey)}`).get()).data()!.status, 'done');
    assert.equal(saleCalls, resumeSales); await cleanup();
    const stale = await request(); failSale = true; await activateSanad(deps, stale); failSale = false;
    await resumeActivations(deps, { nowMs: stale.nowMs + 3 * 60 * 60_000, budgetMs: 60_000 });
    assert.equal((await db.doc(`sanad_activations/${activationIdFor(stale.convId, stale.activationKey)}`).get()).data()!.status, 'abandoned');
    assert.equal((await sub(stale)).pendingActivationId, null); assert.equal(await held(), 0);
    assert.deepEqual(await activateSanad(deps, stale), { status: 'refused', reason: 'abandoned' });

    // Expiry vs renewal: pending activation blocks expiry; pending expiry is delivered before reservation.
    for (let i = 0; i < 4; i++) {
      const racing = await request(); done(await activateSanad(deps, racing));
      const s = await sub(racing); s.periods[0].guarantee!.count = 30;
      await db.doc(`sanad_subscriptions/${racing.convId}`).set(s);
      const at = s.endsAtMs! + 1, paymentId = await seedPayment(db, at, 990);
      const results = await Promise.all([
        activateSanad(deps, { ...racing, paymentId, activationKey: 'renew-race-key', nowMs: at }),
        expireDueSubscriptions(deps, { nowMs: at, budgetMs: 60_000 }),
      ]);
      if (results[0].status !== 'done') done(await activateSanad(deps, { ...racing, paymentId, activationKey: 'renew-race-key', nowMs: at + 1000 }));
      const current = await sub(racing); assert.equal(current.status, 'active'); assert.equal(current.periods.length, 2);
      assert(current.endsAtMs! > at); assert.equal(current.seatHeld, true);
      assert.equal(await held(), 1);
      assert.equal((await db.doc(`sanad_conversations/${racing.convId}`).get()).data()!.state.expiredAtMs, null);
      // Deterministic commit fence: a previously prepared expiry cannot overwrite this paid turn.
      const owner = randomUUID(); assert((await acquireLease(db, racing.convId, owner, at)).ok);
      await assert.rejects(commitTurn(db, { convId: racing.convId, owner, nowMs: at,
        state: initialFunnelState({ nowMs: at }), transcript: [], inboundId: null, consents: [], handoff: null,
        events: [], rotateSubject: false, expiryAtMs: at }), StaleSubscriptionExpiry);
      await assert.rejects(commitTurn(db, { convId: racing.convId, owner, nowMs: at,
        state: initialFunnelState({ nowMs: at }), transcript: [], inboundId: null, consents: [], handoff: null,
        events: [], rotateSubject: false, activationId: activationIdFor(racing.convId, racing.activationKey) }), StaleSubscriptionActivation);
      await releaseLease(db, racing.convId, owner);
      assert.equal(await deliverExpiryTurn(deps, racing.convId, at), false);
      await cleanup();
    }
    // S4#4: the price, duration and live/test mode the staff confirmed must still be the live terms.
    const terms = await config(), eng = terms.plans.find(p => p.id === 'sanad_eng_30d')!;
    const confirmed = { priceEgp: eng.priceEgp, durationDays: eng.durationDays, test: false };
    const staleTerms = await request();
    for (const expected of [{ ...confirmed, priceEgp: (eng.priceEgp ?? 0) + 200 }, { ...confirmed, durationDays: eng.durationDays + 1 },
      { ...confirmed, test: true }]) {
      assert.deepEqual(await activateSanad(deps, { ...staleTerms, expected }), { status: 'refused', reason: 'terms_changed' });
    }
    assert.equal((await db.doc(`sanad_subscriptions/${staleTerms.convId}`).get()).exists, false, 'a refused confirmation reserves nothing');
    done(await activateSanad(deps, { ...staleTerms, expected: confirmed }));
    // S4#5: a retried manual extension (same operation id) grants the days once.
    const beforeExtension = (await sub(staleTerms)).endsAtMs!;
    for (let i = 0; i < 2; i++) await extendSubscription(db, staleTerms.convId, { kind: 'extension_manual', days: 7, reasonAr: 'تجربة',
      by: prefix, nowMs: ++clock, opId: 'extension-op-0001' });
    assert.equal((await sub(staleTerms)).endsAtMs, beforeExtension + 7 * 86_400_000);
    // S4#6: an unfinished renewal refuses «end now» with a reason instead of a silent success.
    const renewing = { ...staleTerms, paymentId: await seedPayment(db, clock, eng.priceEgp!), activationKey: randomUUID(), nowMs: ++clock, expected: confirmed };
    assert.equal((await activateSanad({ ...deps, runtime: { ...runtime, enabled: false } }, renewing)).status, 'pending');
    const refusedEnd = await endSubscriptionNow(deps, staleTerms.convId, { by: prefix, nowMs: ++clock });
    assert.equal(refusedEnd.ended, false); assert.equal(refusedEnd.reason, 'activation_in_progress');
    assert.equal((await sub(staleTerms)).status, 'active');
    await resumeActivations(deps, { nowMs: renewing.nowMs + 180_000, budgetMs: 60_000 });
    // S4#16: ending stamps the unfinished periods; contractual end dates stay for audit.
    const endAt = renewing.nowMs + 200_000, contractual = (await sub(staleTerms)).periods.map(p => p.endMs);
    assert.equal((await endSubscriptionNow(deps, staleTerms.convId, { by: prefix, nowMs: endAt })).ended, true);
    const endedPeriods = (await sub(staleTerms)).periods;
    assert.deepEqual(endedPeriods.map(p => p.endMs), contractual);
    assert(endedPeriods.length >= 2 && endedPeriods.every(p => p.endMs > endAt ? p.endedAtMs === endAt : p.endedAtMs === undefined));
    const waiting = await request(); await addToWaitlist(db, { ...wait, convId: waiting.convId });
    await removeFromWaitlist(db, waiting.convId, { by: prefix, nowMs: ++clock });
    assert.equal((await db.doc(`sanad_waitlist/${waiting.convId}`).get()).data()!.status, 'removed');
    await (await import('./sanad-stage5b-plans-cases')).stage5bPlansCases(db);
    console.log('✓ plans config/audit, activation races, seats, guarantees, recovery, expiry fencing and gateway ownership/outbox');
  } finally { await db.terminate(); await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
