import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

// Owner 2026-12-24: one approved message to each customer who wanted to start and was left waiting; Sanad keeps the chat when they ask for a person; a payment is said again until confirmed.
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped offer reminders: FIRESTORE_EMULATOR_HOST not set'); return; }
  const app = initializeApp({ projectId: 'demo-sanad' }), db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  // The number nobody watches: `uncappedReplies` pins it by its session.
  const session = 'gw_cveeez_9b887060', MIN = 60_000, HOUR = 60 * MIN, tag = randomUUID().slice(0, 6);
  process.env.SANAD_ID_PEPPER = 'gateway-offer-reminder-test-only-'.repeat(3);
  const env = { NODE_ENV: 'production', SANAD_ENABLED: 'true', SANAD_DRY_RUN: 'false', SANAD_LIVE_DELIVERY: 'true', SANAD_ID_PEPPER: process.env.SANAD_ID_PEPPER, SANAD_GATEWAY_SESSIONS: session };
  const { saveGatewayInboundMessage: save } = await import('../gateway/save');
  const { processGatewayConversation } = await import('../sanad/gateway/worker');
  const { OFFER_REMINDERS_DOC, runOfferReminders } = await import('../sanad/gateway/offer-reminders');
  const { remindUnconfirmedPayments, routeSanadHandoffs } = await import('../gateway/sanad-handoff');
  const { dispatchSanadOutbox } = await import('../sanad/gateway/dispatch');
  const { conversationIdFor } = await import('../sanad/funnel/ids');
  const { memoryBlobStore } = await import('../sanad/storage/blob-store');
  const { buildGatewayConversationId } = await import('../gateway/normalize');
  const copy = await import('../sanad/funnel/copy');
  const { DEFAULT_SANAD_PLANS } = await import('../sanad/plans/types');
  const { SANAD_TRACK_IDS } = await import('../sanad/tracks');
  const plans = SANAD_TRACK_IDS.flatMap(track => [
    { id: `sanad_${track}_trial`, track, labelAr: `${track} تجربة`, priceEgp: 250, durationDays: 7, returning: false, active: true, trial: { jobs: 7, maxExtensions: 1 } },
    { id: `sanad_${track}_month`, track, labelAr: `${track} شهر`, priceEgp: 900, durationDays: 30, returning: false, active: true }]);
  const paymentMethods = [{ id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: 'حوّل {amount} على 01000000001' }, { id: 'instapay', labelAr: 'انستا باي', textAr: 'حوّل {amount} على test@instapay' }];
  const TEN = Date.parse(`${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T08:00:00Z`), LISTED = TEN - 8 * HOUR;
  const runtime = { enabled: true, killed: false, dryRun: false }, sessions = new Set([session]);
  const deps = { db, blobStore: memoryBlobStore(), env, runtime, search: null, llm: { providersFor: () => [], transcribersFor: () => [] } };
  let clock = TEN - 20 * HOUR, serial = 0;
  const base = String(parseInt(tag, 16) % 1_000_000).padStart(6, '0'), phone = (n: number) => `201${base}${String(n).padStart(3, '0')}`, id = (n: number) => buildGatewayConversationId(session, phone(n));
  const gateway = (n: number) => db.collection('gateway_conversations').doc(id(n)), conversation = (n: number) => db.collection('sanad_conversations').doc(conversationIdFor('gateway', id(n), env));
  const state = async (n: number) => (await conversation(n).get()).data()!.state;
  const outbox = async (n: number) => (await db.collection('sanad_outbox').where('gatewayConversationId', '==', id(n)).get()).docs.map(d => ({ ref: d.ref, ...d.data() }) as { ref: FirebaseFirestore.DocumentReference; text: string; status: string; reason?: string; createdAtMs: number; index: number; dayOnly?: boolean; kind: string })
    .sort((a, b) => a.createdAtMs - b.createdAtMs || a.index - b.index);
  const queued = async (n: number) => (await outbox(n)).filter(r => r.status === 'queued');
  async function inbound(n: number, body: string, atMs = (clock += 5000)) {
    clock = Math.max(clock, atMs);
    const result = await save({ id: randomUUID(), event: 'message', timestamp: atMs, session, metadata: { brandId: 'test' },
      payload: { id: `message_${tag}_${++serial}`, from: phone(n) + '@c.us', to: '201999999999@c.us', type: 'chat', body, timestamp: Math.floor(atMs / 1000) } }, { sanadGate: async () => ({ routing: 'live' as const, goLiveAtMs: TEN - 48 * HOUR }) });
    assert.ok(result.saved && !result.duplicate);
  }
  const run = (n: number, nowMs = ++clock) => processGatewayConversation({ ...deps, nowMs: () => nowMs, fetchMedia: async () => null, moderatorActive: async () => false }, id(n));
  /** What was queued so far left yesterday; the rest of the test looks at new messages only. */
  const settle = async (n: number) => { for (const r of await queued(n)) await r.ref.update({ status: 'sent' }); };
  /** A customer who saw the offer yesterday. */
  async function customer(n: number, patch: Record<string, unknown> = {}, gatewayPatch: Record<string, unknown> = {}) {
    await inbound(n, 'السلام عليكم'); await run(n);
    await conversation(n).update({ 'state.stage': 'paywall', 'state.consent': { version: 'consent-v1', atMs: clock, inboundId: 'c', reply: '1' }, 'state.jobSearch': null, ...patch });
    await gateway(n).update({ 'sanad.stage': 'paywall', lastMessageDirection: 'outbound', ...gatewayPatch }); await settle(n);
  }
  const list = (items: { id: string; answer?: boolean; back?: 'answer' | 'quiet'; subscriber?: true; text?: string; field?: { track: 'hospitality'; roleId: null } }[], extra = {}) => db.doc(OFFER_REMINDERS_DOC).set({ listId: `l${tag}`, listedAtMs: LISTED, fromMs: TEN, untilMs: TEN + 3 * HOUR, gapMs: 90_000, items, ...extra });
  const pass = (nowMs: number) => runOfferReminders(deps, { nowMs, sessions });
  const dispatch = (nowMs: number, sent: string[]) => dispatchSanadOutbox({ db, env, now: () => nowMs, sleep: async () => {}, runtimeFresh: async () => runtime,
    claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordSuccess: async () => {}, recordFailure: async () => {}, mirror: async () => {},
    send: async (_session, _address, text, beforeSend) => { if (!await beforeSend()) return { aborted: true }; sent.push(text); return 'provider-' + randomUUID(); } }, { budgetMs: 60_000 });
  try {
    await db.doc('sanad_config/runtime').set({ dryRun: false }); await db.doc('sanad_config/plans').set({ ...DEFAULT_SANAD_PLANS, plans, paymentMethods });
    await db.collection('gateway_sessions').doc(session).set({ brandId: 'test', status: 'WORKING' }); await db.collection('sanad_gateway_sessions').doc(session).set({ mode: 'live', goLiveAtMs: TEN - 48 * HOUR });

    // (1) One customer a call, never before the hour, a gap between them, and the list empties itself.
    await customer(1); await customer(2, { 'state.owner': 'human', 'state.handoff': { reason: 'human_request', atMs: clock, inboundId: null, resumeStage: 'paywall' } });
    await gateway(2).update({ 'sanad.owner': 'human', 'sanad.reason': 'handoff', 'sanad.detail': 'human_request', 'sanad.protected': true, 'sanad.sinceMs': clock, 'sanad.seq': 5 });
    await customer(3); await customer(4, { 'state.paid': { activationId: 'a', atMs: clock, by: 'staff' } }); await customer(5, { 'state.payment': { awaitingReceipt: true, screenshotAsked: true } });
    await inbound(3, 'انا كملت لوحدي', LISTED + MIN);
    await list([1, 2, 3, 4, 5, 99].map(n => ({ id: id(n) })));
    assert.equal(await pass(TEN - 1), null); assert.equal((await queued(1)).length, 0);
    assert.equal(await pass(TEN), 'sent'); assert.equal(await pass(TEN + 60_000), null, 'the gap');
    assert.deepEqual((await queued(1)).map(r => [r.text, r.kind, r.dayOnly]), [[copy.OFFER_REMINDER, 'reply', true]]);
    assert.equal(await pass(TEN + 2 * MIN), 'sent'); assert.equal((await gateway(2).get()).data()!.sanad.owner, 'sanad'); assert.deepEqual((await queued(2)).map(r => r.text), [copy.OFFER_REMINDER], 'taken back without another word');
    assert.equal((await state(2)).owner, 'sanad');
    clock = TEN + 2 * MIN;
    for (const expected of ['skipped:wrote', 'skipped:subscribed', 'skipped:opted_out_or_paid', 'skipped:chat']) assert.equal(await pass(clock += 2 * MIN), expected);
    assert.equal(await pass(clock + HOUR), null); const done = (await db.doc(OFFER_REMINDERS_DOC).get()).data()!;
    assert.deepEqual([done.items, done.results], [[], ['sent', 'sent', 'skipped:wrote', 'skipped:subscribed', 'skipped:opted_out_or_paid', 'skipped:chat']]);
    // The same list written again by mistake sends nothing twice.
    await list([{ id: id(1) }]); assert.match((await pass(TEN + 50 * MIN))!, /^failed:duplicate$/); assert.equal((await outbox(1)).filter(r => r.text === copy.OFFER_REMINDER).length, 1);
    // It leaves, and «1» under it opens the payment.
    const sent: string[] = []; await dispatch(TEN + 51 * MIN, sent); assert.equal(sent.filter(t => t === copy.OFFER_REMINDER).length, 2, JSON.stringify((await outbox(1)).map(r => [r.status, r.reason])));
    assert.ok((await state(1)).offerQuestion.sentAtMs); clock = TEN + 52 * MIN;
    await inbound(1, '1'); await run(1); assert.equal((await state(1)).payment?.plan ?? (await state(1)).handoff?.reason, 'trial', (await outbox(1)).at(-1)?.text);

    // (2) A changed price never goes out as the old one; a list too late is dropped; a switched-off service sends nothing.
    clock = TEN - 19.5 * HOUR; await customer(6); await list([{ id: id(6) }]); await db.doc('sanad_config/plans').update({ plans: plans.map(p => ({ ...p, priceEgp: p.priceEgp + 1 })) });
    assert.equal(await pass(TEN), 'skipped:prices'); await db.doc('sanad_config/plans').update({ plans });
    await list([{ id: id(6) }]); assert.equal(await pass(TEN + 4 * HOUR), null); assert.deepEqual((await db.doc(OFFER_REMINDERS_DOC).get()).data()!.results, ['expired:1']);
    await list([{ id: id(6) }]); assert.equal(await runOfferReminders({ ...deps, env: { ...env, SANAD_LIVE_DELIVERY: 'false' } }, { nowMs: TEN, sessions }), null); assert.equal((await db.doc(OFFER_REMINDERS_DOC).get()).data()!.items.length, 1); assert.equal((await queued(6)).length, 0);

    // (3) «وقف» by mistake, then «عايز اشترك»: that message is read now, and they are back.
    clock = TEN - 19 * HOUR; await customer(7); await inbound(7, 'وقف'); await run(7); await settle(7); assert.equal((await gateway(7).get()).data()!.optedOut, true);
    await db.collection('gateway_messages').add({ conversationId: id(7), direction: 'inbound', type: 'text', content: { text: 'عوزه اشترك معاكم' }, timestamp: Timestamp.fromMillis(clock += 3 * MIN), brandId: 'test' });
    await gateway(7).update({ lastInboundAt: Timestamp.fromMillis(clock), lastMessageDirection: 'inbound' });
    await list([{ id: id(7) }]); assert.equal(await pass(TEN), 'skipped:opted_out_or_paid');
    await list([{ id: id(7), answer: true }]); assert.equal(await pass(TEN), 'answered'); assert.equal((await gateway(7).get()).data()!.optedOut, false); assert.equal((await gateway(7).get()).data()!.sanad.stopped, false);
    assert.notEqual((await state(7)).stage, 'stopped'); assert.ok((await queued(7)).length);

    // (3b) #147: words approved for one customer. The number in them is the payment, so what follows is a receipt; a wrong number or price stays home.
    clock = TEN - 18.5 * HOUR; const NUMBER = '01000000001', chosen = { awaitingReceipt: true, screenshotAsked: false, plan: 'trial', choosing: true };
    for (const n of [11, 12, 13, 14, 15]) await customer(n, { 'state.payment': chosen });
    await customer(16, { 'state.stage': 'job_search', 'state.consent': null, 'state.jobSearch': { outside: true } }); await gateway(16).update({ 'sanad.stage': 'job_search' });
    // They took office work because restaurants were closed, and picked a period.
    await conversation(15).update({ 'state.profile': { track: 'hr_admin', roleIds: ['adm_secretary'], years: 6, cityText: 'منيا القمح', governorate: 'sharqia', metro: null, gender: 'male', militaryStatus: 'completed', nationality: 'EG',
      certificates: [], skills: [], currentEmployer: null, summaryAr: 'صنايعي في مخبز بلدي', facts: [] }, 'state.planAsked': true });
    await db.doc('sanad_config/plans').update({ paymentMethods: [{ ...paymentMethods[0], textAr: `حوّل {amount} فودافون كاش على ${NUMBER}` }, { ...paymentMethods[1], textAr: `حوّل {amount} على ${NUMBER} من إنستاباي` }] });
    const own = `معاك سند. ده الرقم اللي طلبته:\n${NUMBER}\nحوّل عليه 250 جنيه وابعت صورة التحويل هنا.`, plain = 'معاك سند. مجال المطاعم اتفتح، تحب أدوّرلك فيه؟';
    await list([{ id: id(11), text: own }, { id: id(12), text: plain }, { id: id(13), text: own.replace(NUMBER, '01000000002') }, { id: id(14), text: own.replace('250', '300') }, { id: id(15), text: plain, field: { track: 'hospitality', roleId: null } }]);
    for (const [i, expected] of ['sent', 'sent', 'skipped:number', 'skipped:prices', 'sent'].entries()) assert.equal(await pass(TEN + i * 2 * MIN), expected);
    assert.deepEqual((await queued(11)).map(r => r.text), [own]); assert.deepEqual((await queued(12)).map(r => r.text), [plain]); assert.deepEqual([(await queued(13)).length, (await queued(14)).length], [0, 0]);
    const paid = (await state(11)).payment; assert.deepEqual([paid.awaitingReceipt, paid.plan, paid.method, paid.either, paid.choosing], [true, 'trial', 'vodafone_cash', true, undefined]);
    assert.deepEqual((await state(12)).payment, chosen); assert.deepEqual([(await state(11)).owner, (await gateway(11).get()).data()!.sanad.owner], ['sanad', 'sanad']);
    // «الرقم لو سمحت» under it is answered with the same number, by Sanad.
    await settle(11); clock = TEN + 10 * MIN; await inbound(11, 'الرقم لو سمحت'); await run(11); assert.match((await queued(11))[0].text, new RegExp(NUMBER)); assert.equal((await state(11)).owner, 'sanad');
    // Their first field is open now: the message moves the search and the subscription to it, and they are back at the offer.
    const moved = await state(15); assert.deepEqual([moved.profile.track, moved.payment, moved.stage, moved.offerSearch.field.track], ['hospitality', null, 'paywall', 'hospitality']); assert.ok(moved.profile.roleIds.every((role: string) => role.startsWith('hsp_')));
    await settle(15); await inbound(15, 'مطاعم'); await run(15); const searched = (await queued(15))[0].text; assert.doesNotMatch(searched, /بطريقة تانية|صورة الإيصال/u, searched); assert.equal((await state(15)).profile.track, 'hospitality');
    await settle(15); await inbound(15, 'أسبوع تجربة'); await run(15); assert.deepEqual([(await state(15)).payment?.plan, (await state(15)).profile.track], ['trial', 'hospitality'], (await outbox(15)).at(-1)?.text); assert.match((await queued(15))[0].text, new RegExp(NUMBER));
    // Told «مش متاح» while still searching: the message names the field that opened, so the city alone is the answer.
    await list([{ id: id(16), text: plain, field: { track: 'hospitality', roleId: null } }]); assert.equal(await pass(TEN + 20 * MIN), 'sent'); assert.equal((await state(16)).jobSearch.field.track, 'hospitality');
    await settle(16); await inbound(16, 'القاهرة'); await run(16); const looked = (await queued(16)).map(r => r.text).join('\n'); assert.doesNotMatch(looked, /شغل في إيه|مجالك إيه/u, looked); assert.equal((await state(16)).jobSearch.place.governorate, 'cairo');
    await db.doc('sanad_config/plans').update({ paymentMethods });

    // (4) «عايز أكلم موظف» on this number: one alert, and the chat stays Sanad's.
    clock = TEN + 5 * HOUR; await customer(8); await inbound(8, 'عايز اكلم موظف'); await run(8);
    assert.equal((await gateway(8).get()).data()!.sanad.owner, 'sanad'); assert.match((await queued(8))[0].text, /وصّلت للفريق/u); await settle(8);
    const alerts: { reason: string; stays?: boolean; reminder?: number }[] = [], handoffDeps = { db, now: () => clock, env, hasActiveHuman: async () => true, alertHuman: async (a: typeof alerts[number]) => { alerts.push(a); }, assignGatewayConversation: async () => { throw new Error('nobody is assigned'); } } as never;
    clock += 1000; assert.deepEqual(await routeSanadHandoffs({ gatewayConversationId: id(8) }, handoffDeps), { routed: 1, failed: 0, held: 0 });
    assert.deepEqual(alerts.map(a => [a.reason, a.stays]), [['human_request', true]]); const g8 = (await gateway(8).get()).data()!; assert.deepEqual([g8.sanad.owner, g8.escalated], ['sanad', true]);
    await inbound(8, 'طب تمام'); await run(8); assert.ok((await queued(8)).length, 'they are still answered');

    // (4a) #180: a subscriber whose chat a colleague holds comes back in silence too; a message that sells still never reaches them.
    clock = TEN - 6 * HOUR; await customer(20, { 'state.stage': 'active', 'state.paid': { activationId: 'a', by: 'staff', atMs: clock, endsAtMs: TEN + 90 * HOUR } });
    await db.doc(`sanad_subscriptions/${conversation(20).id}`).set({ status: 'active', endsAtMs: TEN + 90 * HOUR });
    await inbound(20, 'اسمي مكتوب غلط'); await run(20); await settle(20);
    await gateway(20).update({ 'sanad.owner': 'human', 'sanad.reason': 'human_reply', 'sanad.protected': true, 'sanad.sinceMs': clock, 'sanad.lastStaffMessageAtMs': clock, 'sanad.stage': 'active', 'sanad.seq': 8, lastMessageDirection: 'inbound' });
    await list([{ id: id(20) }, { id: id(20), back: 'quiet' }], { listedAtMs: TEN - HOUR });
    assert.deepEqual([await pass(TEN), await pass(TEN + 2 * MIN)], ['skipped:subscribed', 'back:quiet']);
    { const { answerWaitingCustomers } = await import('../sanad/gateway/unanswered'); await answerWaitingCustomers(deps, { nowMs: TEN + 4 * MIN, sessions }); }
    assert.deepEqual([(await gateway(20).get()).data()!.sanad.owner, (await state(20)).owner, (await state(20)).stage, (await queued(20)).length], ['sanad', 'sanad', 'active', 0]);
    // A crisis or a transfer in their chat is a colleague's to finish, on the owner's list too.
    await gateway(20).update({ 'sanad.owner': 'human', 'sanad.reason': 'handoff', 'sanad.detail': 'payment' }); await list([{ id: id(20), back: 'quiet' }], { listedAtMs: TEN - HOUR });
    assert.equal(await pass(TEN), 'skipped:held'); assert.equal((await gateway(20).get()).data()!.sanad.owner, 'human');
    // #184: the owner's words to a subscriber. They wait for the first list, sell nothing, change no step, and go once, exactly as approved.
    const sub = db.doc(`sanad_subscriptions/${conversation(20).id}`), sorry = 'أهلًا بحضرتك 🌷\nأول قايمة وصلتك النهارده.\n1. خبرتك في السكرتارية كام سنة؟\n2. اسمك بالكامل زي ما تحبي يتكتب في الـCV.';
    await gateway(20).update({ 'sanad.owner': 'sanad', 'sanad.reason': 'returned', 'sanad.detail': null, 'sanad.lastStaffMessageAtMs': 0 }); const items = [{ id: id(20), text: sorry, subscriber: true as const }];
    const trialPeriod = { activationId: 'a', planId: 'p', priceEgp: 250, startMs: clock, endMs: TEN + 90 * HOUR, kind: 'new', by: 'staff', guarantee: null };
    await sub.set({ status: 'active', startedAtMs: TEN - 30 * HOUR, endsAtMs: TEN + 90 * HOUR, periods: [trialPeriod] });
    const digest = db.doc(`sanad_digests/${conversation(20).id}_d`); await digest.set({ convId: conversation(20).id, items: [], sentAtMs: TEN - HOUR }); // «no jobs today» is no list
    await list(items, { listedAtMs: TEN - 20 * HOUR }); assert.equal(await pass(TEN), 'waiting:list'); assert.equal((await queued(20)).length, 0);
    await digest.set({ convId: conversation(20).id, items: [{ n: 1 }] }); assert.equal(await pass(TEN + 90_000), 'waiting:list'); await digest.update({ sentAtMs: TEN - 40 * HOUR }); assert.equal(await pass(TEN + 180_000), 'waiting:list', 'an earlier subscription'); await digest.update({ sentAtMs: TEN - HOUR }); const before20 = await state(20);
    assert.equal(await pass(TEN + 5 * MIN), 'sent'); assert.deepEqual((await queued(20)).map(r => r.text), [sorry]);
    { const after20 = await state(20); assert.deepEqual([after20.stage, after20.payment ?? null, after20.awaiting ?? null, after20.owner], [before20.stage, before20.payment ?? null, before20.awaiting ?? null, 'sanad']); }
    assert.equal(await pass(TEN + 7 * MIN), null); assert.deepEqual((await db.doc(OFFER_REMINDERS_DOC).get()).data()!.results, ['sent']); await settle(20);
    await list(items, { listId: `again${tag}` }); assert.equal(await pass(TEN + 7 * MIN), 'skipped:told'); assert.equal((await queued(20)).length, 0, 'the same words never twice, on another list either');
    // Just after a message of theirs it waits; a price, a number, a chat with a colleague and a subscription that ended stop it.
    await gateway(20).update({ lastInboundAt: Timestamp.fromMillis(TEN + 5 * MIN) }); await list([{ ...items[0], text: sorry + '\nشكرًا.' }], { listId: `second${tag}` }); assert.equal(await pass(TEN + 6 * MIN), 'waiting:list'); assert.equal(await pass(TEN + 11 * MIN), 'sent'); await settle(20);
    for (const [bad, patch, expected] of [[`${sorry} بـ250 جنيه`, {}, 'skipped:text'], [`${sorry} ${NUMBER}`, {}, 'skipped:text'], [sorry, { 'sanad.owner': 'human', 'sanad.reason': 'human_reply' }, 'skipped:owner'], [sorry, { 'sanad.owner': 'human', 'sanad.lastStaffMessageAtMs': TEN + 11 * MIN }, 'skipped:staff']] as const) {
      await gateway(20).update({ 'sanad.owner': 'sanad', 'sanad.lastStaffMessageAtMs': 0, ...patch }); await list([{ ...items[0], text: bad }]); assert.equal(await pass(TEN + 12 * MIN), expected);
    }
    await gateway(20).update({ 'sanad.owner': 'sanad', 'sanad.lastStaffMessageAtMs': 0 }); await sub.update({ endsAtMs: TEN }); await list(items); assert.equal(await pass(TEN + 12 * MIN), 'skipped:no_subscription'); assert.equal((await queued(20)).length, 0);
    await sub.delete(); await digest.delete();

    // (4b) #148: chats the staff hold go back to Sanad. `answer` reads what waits; `quiet` sends nothing, also from the waiting-customers pass; an erased chat starts fresh in silence.
    clock = TEN - 5 * HOUR; const { answerWaitingCustomers } = await import('../sanad/gateway/unanswered'); const held = [21, 22, 23, 24, 25];
    for (const n of held) {
      await customer(n, { 'state.owner': 'human', 'state.handoff': { reason: 'unclassified', atMs: clock, inboundId: null, resumeStage: 'job_search' }, ...(n === 23 ? { 'state.stage': 'erased', 'state.consent': null } : {}) });
      await gateway(n).update({ 'sanad.owner': 'human', 'sanad.reason': 'handoff', 'sanad.detail': 'unclassified', 'sanad.protected': true, 'sanad.sinceMs': clock, 'sanad.seq': 5, ...(n === 23 ? { 'sanad.stage': 'erased' } : {}), ...(n === 24 ? { optedOut: true } : {}) });
      if (n !== 23) await inbound(n, n === 21 ? 'محاسب في القاهرة' : 'لا شكرا', TEN - 4 * HOUR);
    }
    await gateway(25).update({ 'sanad.owner': 'sanad' });
    await list(held.map(n => ({ id: id(n), back: n === 21 ? 'answer' as const : 'quiet' as const })), { listedAtMs: TEN - HOUR });
    for (const [i, expected] of ['back:answering', 'back:quiet', 'back:quiet', 'skipped:opted_out_or_paid', 'skipped:owner'].entries()) assert.equal(await pass(TEN + i * 2 * MIN), expected, String(held[i]));
    await answerWaitingCustomers(deps, { nowMs: TEN + 12 * MIN, sessions }); clock = TEN + 13 * MIN; for (const n of [21, 22, 23]) await run(n);
    assert.ok((await queued(21)).length, 'the waiting message is answered'); assert.deepEqual([(await queued(22)).length, (await queued(23)).length], [0, 0]);
    for (const n of [21, 22, 23]) assert.deepEqual([(await gateway(n).get()).data()!.sanad.owner, (await state(n)).owner], ['sanad', 'sanad']);
    assert.equal((await gateway(24).get()).data()!.sanad.owner, 'human'); await inbound(22, 'محاسب في القاهرة', clock += 5000); await run(22); assert.ok((await queued(22)).length, 'the next message is answered as usual');

    // (5) A payment is said again after 30 minutes, 2 hours and 6, and never once somebody answered.
    for (const n of [9, 10]) { clock += 1000; await customer(n, { 'state.payment': { awaitingReceipt: true, screenshotAsked: true } }); await inbound(n, 'حوّلت الفلوس ومفيش وصل'); await run(n); await settle(n); assert.equal((await gateway(n).get()).data()!.sanad.owner, 'human'); }
    alerts.length = 0; const at = clock += 1000; for (const n of [9, 10]) await routeSanadHandoffs({ gatewayConversationId: id(n) }, { ...(handoffDeps as object), hasActiveHuman: async () => false });
    assert.deepEqual(alerts.map(a => [a.reason, a.stays, a.reminder]), [['payment', undefined, undefined], ['payment', undefined, undefined]]); alerts.length = 0;
    await gateway(10).update({ 'sanad.lastStaffMessageAtMs': at + MIN });
    clock = at + 29 * MIN; assert.equal(await remindUnconfirmedPayments(handoffDeps), 0);
    for (const [after, reminder] of [[30 * MIN, 1], [3 * HOUR, 2], [10 * HOUR, 3]]) { clock = at + after; assert.equal(await remindUnconfirmedPayments(handoffDeps), 1); assert.equal(alerts.at(-1)!.reminder, reminder); assert.equal(await remindUnconfirmedPayments(handoffDeps), 0); }
    clock = at + 60 * HOUR; assert.equal(await remindUnconfirmedPayments(handoffDeps), 0); assert.equal(alerts.length, 3);
    console.log('✓ the written offer goes once, one by one; Sanad stays; a payment is said again');
  } finally { await db.terminate(); await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
