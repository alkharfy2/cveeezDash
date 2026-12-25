import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

// DECISIONS #156, end to end: the picture is read in the chat, the payment message is found, and the plan that costs that much is activated, once. All people are made up.
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped payment check: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: 'demo-sanad' }), db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  const session = 'gw_cveeez_9b887060', MIN = 60_000, HOUR = 60 * MIN, tag = randomUUID().slice(0, 6);
  process.env.SANAD_ID_PEPPER = 'gateway-payment-check-test-only-'.repeat(3);
  const env = { NODE_ENV: 'production', SANAD_ENABLED: 'true', SANAD_DRY_RUN: 'false', SANAD_LIVE_DELIVERY: 'true', SANAD_ID_PEPPER: process.env.SANAD_ID_PEPPER, SANAD_GATEWAY_SESSIONS: session };
  const { saveGatewayInboundMessage: save } = await import('../gateway/save');
  const { processGatewayConversation } = await import('../sanad/gateway/worker');
  const { recheckWaitingPayments, remindUnconfirmedPayments, routeSanadHandoffs } = await import('../gateway/sanad-handoff');
  const { conversationIdFor } = await import('../sanad/funnel/ids');
  const { fakeProvider } = await import('../sanad/llm/fake');
  const { memoryBlobStore } = await import('../sanad/storage/blob-store');
  const { buildGatewayConversationId } = await import('../gateway/normalize');
  const { invalidateBrandRegistry } = await import('../brands/server');
  const { DEFAULT_SANAD_PLANS } = await import('../sanad/plans/types');
  const { SANAD_TRACK_IDS } = await import('../sanad/tracks');
  const copy = await import('../sanad/funnel/copy');
  const plans = SANAD_TRACK_IDS.flatMap(track => [
    { id: `sanad_${track}_trial`, track, labelAr: `${track} تجربة`, priceEgp: 250, durationDays: 7, returning: false, active: true, trial: { jobs: 7, maxExtensions: 1 } },
    { id: `sanad_${track}_month`, track, labelAr: `${track} شهر`, priceEgp: 900, durationDays: 30, returning: false, active: true }]);
  const runtime = { enabled: true, killed: false, dryRun: false };
  let clock = Date.now() - 6 * HOUR, serial = 0, shown: Record<string, unknown> = {};
  const provider = { ...fakeProvider(() => shown), id: 'gemini-paid', testOnly: false, budgeted: true };
  const deps = { db, blobStore: memoryBlobStore(), env, runtime, search: null, llm: { providersFor: () => [provider], transcribersFor: () => [] } };
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const base = String(parseInt(tag, 16) % 1_000_000).padStart(6, '0'), phone = (n: number) => `201${base}${String(n).padStart(3, '0')}`, id = (n: number) => buildGatewayConversationId(session, phone(n));
  const convId = (n: number) => conversationIdFor('gateway', id(n), env);
  const gateway = (n: number) => db.collection('gateway_conversations').doc(id(n)), conversation = (n: number) => db.collection('sanad_conversations').doc(convId(n));
  const chat = async (n: number) => (await gateway(n).get()).data()!, state = async (n: number) => (await conversation(n).get()).data()!.state;
  const sales = async (n: number) => (await db.collection('sales').where('conversationId', '==', id(n)).get()).docs.map(d => d.data());
  const sub = async (n: number) => (await db.doc(`sanad_subscriptions/${convId(n)}`).get()).data();
  const handoffs = async (n: number) => (await db.collection('sanad_handoffs').where('convId', '==', convId(n)).get()).docs.sort((a, b) => a.data().atMs - b.data().atMs);
  const outbox = async (n: number) => (await db.collection('sanad_outbox').where('gatewayConversationId', '==', id(n)).get()).docs;
  const settle = async (n: number) => { const texts: string[] = []; for (const d of await outbox(n)) if (d.data().status === 'queued') { texts.push(d.data().text); await d.ref.update({ status: 'sent' }); } return texts; };
  const run = async (n: number) => { const at = ++clock; await processGatewayConversation({ ...deps, nowMs: () => at, fetchMedia: async () => PNG, moderatorActive: async () => false }, id(n)); };
  async function inbound(n: number, body: string, image = false) {
    clock += 5000;
    const result = await save({ id: randomUUID(), event: 'message', timestamp: clock, session, metadata: { brandId: 'cveeez' },
      payload: { id: `message_${tag}_${++serial}`, from: phone(n) + '@c.us', to: '201999999999@c.us', type: image ? 'image' : 'chat', body, timestamp: Math.floor(clock / 1000),
        ...(image ? { hasMedia: true, media: { mimetype: 'image/png', url: 'http://localhost/none' } } : {}) } }, { sanadGate: async () => ({ routing: 'live' as const, goLiveAtMs: clock - 48 * HOUR }) });
    assert.ok(result.saved && !result.duplicate); await run(n);
  }
  /** At the offer, with the account already sent. */
  async function customer(n: number) {
    await inbound(n, 'السلام عليكم');
    await conversation(n).update({ 'state.startedAtMs': clock, 'state.stage': 'paywall', 'state.consent': { version: 'consent-v1', atMs: clock, inboundId: 'c', reply: '1' }, 'state.jobSearch': null, 'state.preview': { status: 'shown', atMs: clock, vacancyIds: [] },
      'state.profile': { track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'مدينة نصر', governorate: 'cairo', metro: 'greater_cairo', gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], skills: [], currentEmployer: null, summaryAr: 'محاسب', facts: [] },
      'state.payment': { awaitingReceipt: true, screenshotAsked: false, plan: 'trial', method: 'vodafone_cash' } });
    await gateway(n).update({ 'sanad.stage': 'paywall' }); await settle(n); clock += 20 * MIN;
  }
  const sms = async (amount: number, patch: Record<string, unknown> = {}) => { const ref = db.collection('sms_payments').doc(`${tag}_${++serial}`);
    await ref.set({ extractedAmount: amount, currency: 'EGP', receivedAt: Timestamp.fromMillis(clock), provider: 'instapay', senderName: null, payerPhone: null, reference: `9${String(serial).padStart(11, '0')}`, isMatched: false, matchStatus: 'unmatched', matchedTaskId: null, voided: false, ...patch }); return ref; };
  const receipt = (patch: Record<string, unknown> = {}) => { shown = { isTransfer: 'yes', status: 'done', amount: '250', currency: 'EGP', reference: '', senderPhone: '', senderName: '', paidAt: '', ...patch }; };
  interface Alert { gatewayId: string; reason: string; finding?: string; verified?: boolean; reminder?: number }
  let alerts: Alert[] = [];
  const hd = { db, now: () => clock, env, runtimeFresh: async () => runtime, hasActiveHuman: async () => false, alertHuman: async (a: Alert) => { alerts.push(a); }, assignGatewayConversation: async () => { throw new Error('nobody is assigned'); } } as never;
  const route = async (n: number, extra: object = {}) => { alerts = []; clock += 1000; return routeSanadHandoffs({ gatewayConversationId: id(n) }, { ...(hd as object), ...extra }); };
  const recheck = async (after: number) => { alerts = []; clock += after; return recheckWaitingPayments(hd); };
  async function activated(n: number, amount: number, payment: FirebaseFirestore.DocumentReference, welcome: string = copy.ACTIVATED) {
    const [s, g, sold, paid] = [await sub(n), await chat(n), await sales(n), (await payment.get()).data()!];
    assert.deepEqual([s?.status, s?.planId, s?.test, s?.pendingActivationId], ['active', amount === 250 ? 'sanad_accounting_trial' : 'sanad_accounting_month', false, null]);
    assert.deepEqual([g.sanad.owner, g.sanad.handoff, g.escalated ?? false, g.ownerLocked, g.assignedModerator ?? null], ['sanad', null, false, undefined, null], 'back with Sanad and locked to nobody');
    assert.deepEqual(sold.map(x => [x.finalAmount, x.createdBy, x.createdByName, x.paymentStatus, x.sanad.paymentId]), [[amount, 'sanad-system', 'سند', 'paid', payment.id]]);
    assert.deepEqual([paid.isMatched, paid.matchedTaskId], [true, sold[0].sanad.activationId && `sanad_${sold[0].sanad.activationId}`]);
    const h = (await handoffs(n)).at(-1)!.data(); assert.deepEqual([h.status, h.route, h.lease, h.remindAtMs, h.recheckAtMs], ['routed', 'verified', null, undefined, undefined]);
    assert.deepEqual(alerts.map(a => [a.gatewayId, a.verified]), [[id(n), true]]); assert.match(alerts[0].finding!, new RegExp(`التحويل وصل \\(${amount} جنيه الساعة \\d\\d:\\d\\d\\)، وسند راجعه بنفسه وفعّل الاشتراك`, 'u'));
    assert.ok((await settle(n)).some(text => text.startsWith(welcome)), 'the welcome is on its way');
  }
  const waits = async (n: number, finding: RegExp) => {
    assert.equal(alerts.length, 1); assert.equal(alerts[0].verified, undefined); assert.match(alerts[0].finding!, finding);
    assert.deepEqual([(await chat(n)).sanad.owner, (await sales(n)).length, (await sub(n))?.status ?? 'none'], ['human', 0, 'none']);
  };
  try {
    await db.doc('sanad_config/runtime').set({ dryRun: false }); await db.doc('sanad_config/plans').set({ ...DEFAULT_SANAD_PLANS, plans, paymentMethods: [{ id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: 'حوّل {amount} على 01000000001' }] });
    await db.doc('gateway_brands/cveeez').set({ status: 'active', features: { registerSale: true } }); invalidateBrandRegistry();
    await db.collection('gateway_sessions').doc(session).set({ brandId: 'cveeez', status: 'WORKING' }); await db.collection('sanad_gateway_sessions').doc(session).set({ mode: 'live', goLiveAtMs: clock - 48 * HOUR });
    for (const old of (await db.collection('sms_payments').get()).docs) await old.ref.delete();

    // (1) A CV is no payment: answered, nobody told, nothing activated, although a message of that price is there.
    await customer(1); const cv = await sms(250); receipt({ isTransfer: 'no' }); await inbound(1, '', true);
    assert.deepEqual([await settle(1), (await handoffs(1)).length, (await state(1)).owner], [[copy.notReceiptAr('image')], 0, 'sanad']); assert.deepEqual(await route(1), { routed: 0, failed: 0, held: 0 }); assert.equal(alerts.length, 0);
    await cv.delete();

    // (2) The receipt a minute after its message: activated by itself, once, also when two workers look together.
    await customer(2); const first = await sms(250); clock += MIN; receipt(); await inbound(2, '', true); assert.deepEqual(await route(2), { routed: 0, failed: 0, held: 1 }, 'the answer leaves first');
    assert.deepEqual(await settle(2), [copy.PAYMENT_RECEIVED]);
    alerts = []; const both = await Promise.all([routeSanadHandoffs({ gatewayConversationId: id(2) }, hd), routeSanadHandoffs({ gatewayConversationId: id(2) }, hd)]); assert.equal(both.reduce((n, c) => n + (c.settled ?? 0), 0), 1);
    await activated(2, 250, first); await route(2); await recheck(3 * MIN); assert.deepEqual([(await sales(2)).length, alerts.length], [1, 0]);
    // A worker that died after the activation and before it wrote it down: the next one finds it done.
    const died = (await handoffs(2))[0].ref; await died.update({ status: 'routing', route: null, lease: { owner: 'dead', untilMs: clock - 1 } });
    assert.equal((await route(2)).settled, 1); assert.deepEqual([alerts.map(a => a.verified), (await sales(2)).length, (await sub(2))!.periods.length], [[true], 1, 1]);

    // (3) That message is used. The next receipt of the same price waits, its own message comes late, and then it is activated.
    await customer(3); await inbound(3, '', true); await settle(3); await route(3); await waits(3, /إيصال تحويل بـ250 جنيه\. مفيش رسالة تحويل.*سند هيفضل يراجع/u);
    await recheck(2 * MIN); assert.equal(alerts.length, 0, 'nothing new, nobody woken'); const late = await sms(250); await recheck(2 * MIN); await activated(3, 250, late);

    // (4) Two people paid 250 in these minutes, and nothing says who is who: a person decides, also later.
    await customer(4); const x = await sms(250), y = await sms(250); await inbound(4, '', true); await settle(4); await route(4); await waits(4, /وصلت رسالة تحويل بـ250 جنيه.*مفيش حاجة تأكد إنها بتاعته/u);
    await recheck(3 * MIN); assert.deepEqual([(await sales(4)).length, (await x.get()).data()!.isMatched, (await y.get()).data()!.isMatched], [0, false, false]);
    // Half an hour later the reminder says what is known. A colleague answers: Sanad stops looking.
    alerts = []; clock += 28 * MIN; assert.equal(await remindUnconfirmedPayments(hd), 1); assert.match(alerts[0].finding!, /250 جنيه/u);
    await gateway(4).update({ 'sanad.lastStaffMessageAtMs': clock }); await y.delete(); await recheck(20 * MIN); assert.equal((await sales(4)).length, 0); assert.equal((await handoffs(4))[0].data().recheckAtMs, undefined); await x.delete();

    // (5) «حوّلت» with the message from their own mobile here: the month, without a picture.
    await customer(5); const month = await sms(900, { provider: 'vodafone', payerPhone: phone(5) }); await inbound(5, 'حولت'); assert.equal((await state(5)).owner, 'human'); await settle(5); await route(5); await activated(5, 900, month);
    assert.equal((await sales(5))[0].paymentMethod, 'vodafone_cash');

    // (6) A sum that is no plan's price is said as it is.
    await customer(6); await sms(100, { reference: '900000000100' }); receipt({ amount: '100', reference: '900000000100' }); await inbound(6, '', true); await settle(6); await route(6); await waits(6, /تحويله وصل \(100 جنيه.*مش سعر أي باقة/u);

    // (7) The money is here and the sale cannot be written: the owner hears exactly that, and the next look goes on with the same payment.
    await db.doc('gateway_brands/cveeez').update({ 'features.registerSale': false }); invalidateBrandRegistry(); await customer(7); const blocked = await sms(250); receipt(); await inbound(7, '', true); await settle(7); await route(7);
    await waits(7, /التحويل وصل فعلًا \(250 جنيه.*سند معرفش يفعّل الاشتراك: تسجيل البيع مغلق/u); assert.equal((await blocked.get()).data()!.isMatched, true);
    await db.doc('gateway_brands/cveeez').update({ 'features.registerSale': true }); invalidateBrandRegistry(); await recheck(2 * MIN); await activated(7, 250, blocked);

    // (8) They ask for the money back while they wait: the message that comes then activates nothing.
    await customer(8); receipt(); await inbound(8, '', true); await settle(8); await route(8); await waits(8, /مفيش رسالة تحويل/u); await inbound(8, 'عايز فلوسي');
    assert.equal((await chat(8)).sanad.handoff.claim, false); const sent = async () => (await db.collection('sanad_gateway_work').where('gatewayConversationId', '==', id(8)).get()).size, before = await sent(); await inbound(8, 'فينكم'); assert.equal(await sent(), before, 'from here on only the staff read this chat');
    const refund = await sms(250); await recheck(2 * MIN); assert.deepEqual([(await sales(8)).length, (await refund.get()).data()!.isMatched, alerts.length], [0, false, 1]); assert.match(alerts[0].finding!, /ياخد فلوسه/u); await refund.delete();

    // (9) A dry run and a payment from before the chat bind nothing.
    await customer(9); const dry = await sms(250); await inbound(9, '', true); await settle(9); await route(9, { runtimeFresh: async () => ({ ...runtime, dryRun: true }) }); await waits(9, /تجربة/u); assert.equal((await dry.get()).data()!.isMatched, false); await dry.delete();
    await customer(10); const older = await sms(250, { receivedAt: Timestamp.fromMillis(clock - 3 * HOUR), payerPhone: phone(10) }); await inbound(10, '', true); await settle(10); await route(10); await waits(10, /مفيش رسالة تحويل/u); assert.equal((await older.get()).data()!.isMatched, false);

    // (11) The receipt that follows a second «حوّلت» is checked at once, in silence.
    await customer(11); await inbound(11, 'حولت'); assert.deepEqual(await settle(11), [copy.PAYMENT_SCREENSHOT]); await inbound(11, 'حولت والله'); await settle(11); await route(11); await waits(11, /من غير صورة إيصال/u);
    // The copy the staff can open is written by the webhook; reading the receipt must not take its place.
    const second = await sms(250); clock += MIN; await inbound(11, '', true); const picture = (await db.collection('gateway_messages').where('conversationId', '==', id(11)).get()).docs.map(d => d.data()).find(m => m.type === 'image')!; assert.deepEqual([picture.sanadHandoffMedia, picture.sanadFileId], [true, undefined]);
    assert.deepEqual(await settle(11), []); await route(11); await activated(11, 250, second);
    // (12) The guided chat asks for the money before the data is complete (#171): the field comes from the job they chose.
    await customer(12); await conversation(12).update({ 'state.style': 'guided', 'state.profile': null, 'state.guided': { step: 'pay', at: 'name', greeted: true, started: true, routed: true, method: 1, cv: { jobs: [] },
      chosen: { vacancyId: 'v1', track: 'accounting', roleId: 'acc_general', ad: {}, titleAr: 'محاسب', employerAr: null, placeAr: 'القاهرة' } } });
    const early = await sms(250); receipt(); await inbound(12, '', true); await settle(12); await route(12); await activated(12, 250, early, 'وصل التحويل ✅ اشتراكك بدأ');
    console.log('✓ a proven transfer is activated once, and everything else goes to a person with what was found');
  } finally {
    // The passes of the other suites look at every waiting hand-off and every free payment.
    for (const n of Array.from({ length: 13 }, (_, i) => i + 1)) for (const h of await handoffs(n)) await h.ref.delete();
    for (const left of (await db.collection('sms_payments').get()).docs) if (left.id.startsWith(tag)) await left.ref.delete();
    await db.terminate(); await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
