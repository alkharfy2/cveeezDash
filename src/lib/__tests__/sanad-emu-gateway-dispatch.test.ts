import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type DocumentData, type DocumentReference } from 'firebase-admin/firestore';
import type { DispatchDeps } from '../sanad/gateway/dispatch';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { storeFile, revokeFile } from '../sanad/storage/files';
import { newSubjectId } from '../sanad/funnel/ids';
import { CONSENT_NOTICE_V1 } from '../sanad/funnel/copy';
import { dailyFixture, env as dailyEnv } from './sanad-daily-fixtures';
import { DailyMemory } from './sanad-daily-memory';
import { cairoAt } from '../sanad/alloc/config';
import { businessYmd } from '../tz';

/** Stage 3 transport regressions run entirely in memory, even without the emulator. */
async function stage3UnitCases() {
  const { dispatchSanadOutbox } = await import('../sanad/gateway/dispatch');
  const { gatewayMessageRef } = await import('../sanad/gateway/ids');
  const ymd = '2026-12-03', env = { NODE_ENV: 'test', SANAD_GATEWAY_SESSIONS: 'unit', SANAD_ID_PEPPER: 'stage3-unit-pepper-'.repeat(3) };
  function fixture(kind: 'immediate' | 'summary' | 'digest', nowMs = cairoAt(ymd, '10:00')) {
    const store = new DailyMemory(), convId = 'stage3', subjectId = 'subject', applicationId = 'kit_v1';
    const item = { n: 1, allocId: 'kit', applicationId, channel: 'kit', contentHash: 'content', fileId: 'pdf' };
    store.seed('sanad_config/daily', { enabled: true });
    store.seed('gateway_sessions/unit', { status: 'WORKING' });
    store.seed('sanad_gateway_sessions/unit', { mode: 'transfer_only' });
    store.seed('gateway_conversations/gateway', { clientPhone: '+201001234567', sanad: { owner: 'sanad', seq: 1 } });
    store.seed(`sanad_conversations/${convId}`, { subjectId, state: { owner: 'sanad', stage: 'active', paid: {}, consent: {} } });
    store.seed(`sanad_cv_masters/${convId}`, { subjectId, status: 'approved', current: { hash: 'master' }, approval: { hash: 'master' } });
    store.seed('sanad_postings/post', { eligible: true });
    store.seed('sanad_allocations/kit', { allocId: 'kit', applicationId, convId, channel: 'kit', sourcePostingId: 'post',
      digestYmd: ymd, state: 'reserved', approvedAtMs: nowMs - 100, deliverDeadlineMs: nowMs + 3_600_000 });
    store.seed('sanad_tailored/kit_v1', { applicationId, convId, subjectId, channel: 'kit', status: 'ready', contentHash: 'content',
      masterHash: 'master', approval: { contentHash: 'content' }, cv: { fileId: 'pdf' } });
    store.seed(`sanad_summaries/${convId}_${ymd}`, { convId, subjectId, ymd, status: 'built', kits: [item] });
    store.seed(`sanad_digests/${convId}_${ymd}`, { convId, subjectId, ymd, status: 'built', items: [item] });
    store.seed('sanad_outbox/entry', { convId, gatewayConversationId: 'gateway', session: 'unit', kind: kind === 'immediate' ? 'reply' : 'proactive',
      ownerSeq: 1, createdAtMs: nowMs - 1000, turnKey: 'turn', index: 0, text: 'unit', status: 'queued', notBeforeMs: 0, lease: null,
      ...(kind === 'digest' ? { digestId: `${convId}_${ymd}` } : { kitApplicationId: applicationId }),
      ...(kind === 'summary' ? { summaryId: `${convId}_${ymd}` } : {}) });
    let sends = 0;
    const deps: DispatchDeps = { db: store.db, env, now: () => nowMs, sleep: async () => {},
      runtimeFresh: async () => ({ enabled: true, killed: false, dryRun: false }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordSuccess: async () => {}, recordFailure: async () => {},
      send: async (_s, _a, _t, guard) => { if (!await guard()) return { aborted: true }; sends++; return 'unit_provider'; },
      mirror: async () => {}, kitGate: async () => null };
    return { store, deps, run: () => dispatchSanadOutbox(deps), sends: () => sends };
  }
  // #2: both transport branches must read the current master and posting, including after awaited I/O.
  for (const kind of ['immediate', 'summary'] as const) {
    const valid = fixture(kind); await valid.run(); assert.equal(valid.sends(), 1, `${kind} control sends`);
    if (kind === 'immediate') assert.equal(valid.store.docs.get(`sanad_digests/stage3_${ymd}`)?.kitRefs
      && (valid.store.docs.get(`sanad_digests/stage3_${ymd}`)!.kitRefs as Record<string, string>)[gatewayMessageRef('unit', 'unit_provider', env)], 'kit_v1', '#4 immediate cover reference binds to the digest');
    for (const change of ['unapproved', 'replaced', 'missing_post', 'ineligible', 'closed'] as const) {
      for (const stage of ['before', 'claim', 'transport'] as const) {
        const f = fixture(kind);
        const mutate = () => {
          if (change === 'unapproved') f.store.docs.get('sanad_cv_masters/stage3')!.status = 'awaiting_approval';
          if (change === 'replaced') f.store.seed('sanad_cv_masters/stage3', { subjectId: 'subject', status: 'approved', current: { hash: 'new' }, approval: { hash: 'new' } });
          if (change === 'missing_post') f.store.docs.delete('sanad_postings/post');
          if (change === 'ineligible') f.store.docs.get('sanad_postings/post')!.eligible = false;
          if (change === 'closed') f.store.docs.get('sanad_postings/post')!.closedAtMs = f.deps.now();
        };
        if (stage === 'before') mutate();
        else if (stage === 'claim') f.deps.claimSlot = async () => { mutate(); return { allowed: true, reason: 'ok' }; };
        else f.deps.send = async (_s, _a, _t, guard) => { mutate(); assert.equal(await guard(), false); return { aborted: true }; };
        await f.run();
        assert.equal(f.sends(), 0, `${kind} ${change} ${stage}`);
        assert.equal(f.store.docs.get('sanad_outbox/entry')?.status, 'cancelled');
        assert.equal(f.store.docs.get('sanad_outbox/entry')?.reason, 'kit_unavailable');
      }
    }
  }
  // Same-route fee evidence is rechecked after preparation, at the final kit transport boundary.
  for (const kind of ['immediate', 'summary'] as const) for (const sameRoute of [true, false]) {
    const f = fixture(kind);
    f.store.docs.get('sanad_allocations/kit')!.vacancyId = 'synthetic_vacancy';
    f.store.docs.get('sanad_postings/post')!.applyUrl = 'https://synthetic.test/apply/one';
    f.store.seed('sanad_vacancies/synthetic_vacancy', { members: { post: { disposition: 'kit' }, unsafe: { disposition: 'drop' } } });
    f.deps.claimSlot = async () => {
      f.store.seed('sanad_postings/unsafe', { flags: ['fee_request'],
        applyUrl: sameRoute ? 'https://synthetic.test/apply/one' : 'https://synthetic.test/apply/other' });
      return { allowed: true, reason: 'ok' };
    };
    await f.run();
    assert.equal(f.sends(), sameRoute ? 0 : 1, `${kind}: correlated routes only`);
  }
  // #122: the first list sent starts the trial's days and its jobs count; the send is recorded once.
  {
    const f = fixture('digest'), path = 'sanad_subscriptions/stage3', now = f.deps.now(), day = 86_400_000;
    const guarantee = { type: 'listed_jobs', target: 7, count: 0, approvedSends: 0, interviewReported: false, maxExtensions: 1 };
    f.store.seed(path, { status: 'active', test: false, endsAtMs: now + 12 * day, updatedAtMs: 1, flags: {},
      periods: [{ kind: 'new', startMs: now - 2 * day, endMs: now + 12 * day, daysFromFirstList: 7, guarantee }] });
    await f.run(); await f.run();
    const sub = f.store.docs.get(path) as { endsAtMs: number; periods: { startMs: number; daysFromFirstList?: number; guarantee: { count: number } }[] };
    assert.equal(f.sends(), 1); assert.equal(sub.endsAtMs, now + 7 * day);
    assert.deepEqual([sub.periods[0].startMs, sub.periods[0].daysFromFirstList, sub.periods[0].guarantee.count], [now, undefined, 1]);
    // An ordinary month is not touched by its lists.
    const g = fixture('digest'); const month = { status: 'active', test: false, endsAtMs: now + day, updatedAtMs: 1, flags: {},
      periods: [{ kind: 'new', startMs: 0, endMs: now + day, guarantee: { ...guarantee, type: 'kits_or_sends', target: 30 } }] };
    g.store.seed(path, structuredClone(month)); await g.run(); assert.equal(g.sends(), 1); assert.deepEqual(g.store.docs.get(path), month);
  }
  // #1 and #6: dispatch stamps its time; the acknowledgement boundary is exclusive, also with owner config.
  for (const cutoff of ['13:00', '14:30']) for (const offset of [-1, 0, 60_000]) {
    const f = fixture('digest', cairoAt(ymd, cutoff) + offset);
    f.store.seed('sanad_config/alloc', { ackDeadlineLocal: cutoff });
    await f.run();
    assert.equal(f.sends(), offset < 0 ? 1 : 0);
    if (offset < 0) assert.equal(f.store.docs.get(`sanad_digests/stage3_${ymd}`)?.sentAtMs, f.deps.now());
    else {
      assert.equal(f.store.docs.get('sanad_outbox/entry')?.reason, 'stale_digest');
      assert.equal(f.store.docs.get(`sanad_digests/stage3_${ymd}`)?.status, 'skipped');
      assert.equal([...f.store.docs.keys()].filter(p => p.startsWith('sanad_outbox/')).length, 1, 'suppression adds no customer message');
    }
  }
}

async function main() {
  await stage3UnitCases();
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('Skipped gateway dispatch: FIRESTORE_EMULATOR_HOST not set'); return;
  }
  const app = initializeApp({ projectId: 'demo-sanad' }), db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  const { dispatchSanadOutbox: dispatch, outboxCairoDay } = await import('../sanad/gateway/dispatch');
  const { recordSanadAck, markSessionInflight } = await import('../sanad/gateway/acks');
  const { gatewayInboundId, gatewayMessageRef } = await import('../sanad/gateway/ids');
  const { textHash } = await import('../sanad/gateway/ownership');
  {
    const name = 'PDF delivered and acked before cover dispatch still sends the cover text';
    const projectId = `demo-kit-ack-${randomUUID().slice(0, 8)}`, kitApp = initializeApp({ projectId }, projectId), kitDb = getFirestore(kitApp);
    try {
      const f = await dailyFixture(kitDb), x = await f.offer(undefined, true, 'kit'); await f.summaries();
      let sends = 0;
      const fakeSend = async (_session: string, _address: string, _payload: unknown, beforeSend: () => Promise<boolean>) => {
        assert(await beforeSend()); return `synthetic-kit-ack-${++sends}`;
      };
      const deps: DispatchDeps = { ...f.dispatch(), blobStore: f.blobStore, runtimeFresh: async () => ({ enabled: true, killed: false, dryRun: false }),
        claimSlot: async () => ({ allowed: true, reason: 'ok' }), send: fakeSend, sendFile: fakeSend };
      const entries = (await kitDb.collection('sanad_outbox').where('kitApplicationId', '==', x.a.applicationId).get()).docs;
      const pdf = entries.find(d => d.data().document)!, cover = entries.find(d => !d.data().document)!;
      assert.equal((await dispatch(deps, { gatewayConversationId: x.gatewayId, limit: 2 })).sent, 2, name);
      assert.equal((await cover.ref.get()).data()!.status, 'queued', name);
      const sentPdf = (await pdf.ref.get()).data()!;
      await recordSanadAck({ db: kitDb, env: dailyEnv, now: () => f.evening + 60_000 }, {
        session: sentPdf.session, providerMessageId: sentPdf.providerMessageId, level: 2, atMs: f.evening + 60_000 });
      assert.equal((await f.allocation(x.a.allocId)).state, 'delivered', name);
      // A delivered kit no longer needs a reservation deadline for its remaining cover text.
      await kitDb.doc(`sanad_allocations/${x.a.allocId}`).update({ deliverDeadlineMs: null });
      assert.equal((await dispatch(deps, { gatewayConversationId: x.gatewayId })).sent, 1, name);
      assert.equal((await cover.ref.get()).data()!.status, 'sent', name); assert.equal(sends, 3, name);
      assert.equal((await f.allocation(x.a.allocId)).state, 'delivered', name);
      console.log(`✓ ${name}`);
    } finally { await kitDb.terminate(); await deleteApp(kitApp); }
  }
  const session = `dispatch-${randomUUID().slice(0, 8)}`;
  const env = { NODE_ENV: 'test', SANAD_GATEWAY_SESSIONS: session, SANAD_ID_PEPPER: 'dispatch-test-only-'.repeat(3) };
  let clock = Date.now(), serial = 0, sendCount = 0, claimCount = 0, successes = 0;
  let runtime = { enabled: true, killed: false, dryRun: false };
  let slot = { allowed: true, reason: 'ok' };
  let sendError: Error | null = null, mirrorError = false;
  let duringSend: (() => Promise<void>) | null = null, duringClaim: (() => Promise<void>) | null = null;
  let beforeGuard: (() => Promise<void>) | null = null;
  // The ledger gate itself is covered with real kits in sanad-emu-alloc; here it is a switch.
  let kitGateReason: string | null = null, kitGateCalls = 0;
  const failures: string[] = [], mirrors: Parameters<DispatchDeps['mirror']>[0][] = [], refs = new Map<string, DocumentReference>();
  const blobStore = memoryBlobStore(), documentSends: { data: string; filename: string; mimetype: string; caption: string }[] = [];
  const track = (ref: DocumentReference) => { refs.set(ref.path, ref); return ref; };
  const ackRef = (id: string, s = session) => track(db.collection('sanad_outbox_acks').doc(gatewayInboundId(s, id, env)));
  const deps: DispatchDeps = { db, env, now: () => clock, sleep: async ms => { clock += ms; }, runtimeFresh: async () => ({ ...runtime }),
    blobStore,
    sendFile: async (_session, _address, file, beforeSend) => {
      if (beforeGuard) await beforeGuard();
      if (!await beforeSend()) return { aborted: true };
      assert(!('url' in file)); assert(file.data); documentSends.push({ ...file });
      sendCount++; if (duringSend) await duringSend(); if (sendError) throw sendError;
      const id = `provider-${session}-${sendCount}`; ackRef(id); return id;
    },
    claimSlot: async p => { claimCount++; assert.equal(p.dailyCap, p.kind === 'sanad_reply' ? 300 : 80);
      if (p.kind === 'sanad_proactive') assert.equal(p.subCap, 30);
      if (duringClaim) await duringClaim(); return slot; },
    recordSuccess: async () => { successes++; }, recordFailure: async (_s, kind) => { failures.push(kind); },
    send: async (_session, _address, _text, beforeSend) => {
      if (beforeGuard) await beforeGuard();
      if (!await beforeSend()) return { aborted: true };
      sendCount++; if (duringSend) await duringSend(); if (sendError) throw sendError;
      const id = `provider-${session}-${sendCount}`; ackRef(id); return id; },
    mirror: async input => { if (mirrorError) throw new Error('fake mirror outage'); mirrors.push(input); },
    kitGate: async () => { kitGateCalls++; return kitGateReason; },
  };
  async function seed(patch: DocumentData = {}, gatewayPatch: DocumentData = {}) {
    serial++;
    const gateway = track(db.collection('gateway_conversations').doc(`${session}__${serial}`));
    const conv = track(db.collection('sanad_conversations').doc(`conv_${session}_${serial}`));
    const entry = track(db.collection('sanad_outbox').doc(`entry_${session}_${serial}_0`));
    const createdAtMs = clock - 100;
    await gateway.set({ clientPhone: '+201001234567', brandId: 'test', sanad: { owner: 'sanad', seq: 1,
      reason: 'new_after_go_live', decidedBy: 'system', sinceMs: createdAtMs, protected: true, ...gatewayPatch } });
    await conv.set({ state: { paid: { activationId: 'test' }, consent: { version: 'test' }, stage: 'active' } });
    await entry.set({ convId: conv.id, gatewayConversationId: gateway.id, session, kind: 'reply', text: 'رسالة سند',
      ownerSeq: 1, createdAtMs, triggerAtMs: createdAtMs, control: null, turnKey: 'turn', index: 0,
      notBeforeMs: createdAtMs, attempts: 0, lease: null, status: 'queued', ...patch });
    const daily = track(db.collection('sanad_outbox_daily').doc(`${conv.id}_${outboxCairoDay(clock)}`));
    return { gateway, conv, entry, daily, run: (options = {}) => dispatch(deps, { gatewayConversationId: gateway.id, ...options }),
      data: async () => (await entry.get()).data()! };
  }
  async function second(first: Awaited<ReturnType<typeof seed>>, patch: DocumentData = {}) {
    const ref = track(db.collection('sanad_outbox').doc(first.entry.id.replace(/_0$/, '_1')));
    // Other words than the first: the same words twice are sent once (Dec 26).
    const data = await first.data(); await ref.set({ ...data, index: 1, ...(data.text === 'رسالة سند' ? { text: 'رسالة سند التانية' } : {}), ...patch }); return ref;
  }
  async function seedDocument() {
    const item = await seed(), subjectId = newSubjectId(), bytes = Buffer.from('%PDF-fixed-document-bytes');
    await item.conv.update({ subjectId });
    const stored = await storeFile({ db, store: blobStore }, { kind: 'pdf', subjectKey: subjectId, bytes, contentType: 'application/pdf' });
    assert(!stored.error);
    track(db.doc(`sanad_files/${stored.fileId}`)); track(db.doc(`sanad_file_subjects/${subjectId}`));
    await item.entry.update({ document: { fileId: stored.fileId, fileName: 'Sanad-CV.pdf', mimeType: 'application/pdf', caption: 'ده الـ CV' } });
    return { ...item, fileId: stored.fileId, bytes };
  }
  async function seedKit() {
    const item = await seedDocument(), subjectId = (await item.conv.get()).data()!.subjectId;
    const applicationId = `synthetic-kit-${session}-${serial}_v1`, allocId = applicationId.slice(0, -3);
    const summary = track(db.doc(`sanad_summaries/summary-${session}-${serial}`));
    const allocation = track(db.doc(`sanad_allocations/${allocId}`)), tailored = track(db.doc(`sanad_tailored/${applicationId}`));
    await item.conv.update({ 'state.owner': 'sanad' });
    await summary.set({ convId: item.conv.id, subjectId, status: 'built', ymd: outboxCairoDay(clock),
      kits: [{ n: 1, allocId, applicationId, fileId: item.fileId, contentHash: 'synthetic-approved-hash' }] });
    const posting = track(db.doc(`sanad_postings/kit-${session}-${serial}`));
    await posting.set({ eligible: true });
    await track(db.doc(`sanad_cv_masters/${item.conv.id}`)).set({ subjectId, status: 'approved',
      current: { hash: 'synthetic-master' }, approval: { hash: 'synthetic-master' } });
    await allocation.set({ convId: item.conv.id, applicationId, sourcePostingId: posting.id, channel: 'kit', state: 'reserved', deliverDeadlineMs: clock + 3_600_000 });
    await tailored.set({ convId: item.conv.id, subjectId, applicationId, status: 'ready', contentHash: 'synthetic-approved-hash',
      masterHash: 'synthetic-master', approval: { contentHash: 'synthetic-approved-hash' }, review: null });
    await item.entry.update({ kind: 'proactive', summaryId: summary.id, kitApplicationId: applicationId });
    const { document: _document, ...base } = await item.data();
    const cover = track(db.doc(`sanad_outbox/${item.entry.id.replace(/_0$/, '_1')}`));
    await cover.set({ ...base, index: 1, text: 'Synthetic cover letter' });
    return { ...item, summary, allocation, tailored, cover };
  }
  const sessionRef = track(db.doc(`gateway_sessions/${session}`));
  const gateRef = track(db.doc(`sanad_gateway_sessions/${session}`));
  const healthRef = track(db.doc(`gateway_number_health/${session}`));
  const ack = (providerMessageId: string, level: -1 | 0 | 1 | 2 | 3 | 4, atMs = clock, s = session) =>
    recordSanadAck({ db, env, now: () => clock }, { session: s, providerMessageId, level, atMs });
  try {
    await sessionRef.set({ status: 'WORKING' }); await gateRef.set({ mode: 'transfer_only' });
    const dailyConfig = db.doc('sanad_config/daily'), previousDaily = await dailyConfig.get();
    try {
      await dailyConfig.set({ enabled: true });
      const valid = await seedKit(), validBefore = sendCount;
      await valid.run(); assert.equal(sendCount, validBefore + 2);
      assert.equal((await valid.data()).status, 'sent'); assert.equal((await valid.cover.get()).data()!.status, 'sent');
      for (const stage of ['before_dispatch', 'during_claim', 'before_transport'] as const) {
        for (const change of ['admin_release', 'customer_cancel', 'reviewer_release', 'stale_application', 'authorised', 'delivered',
          'expired', 'no_deadline', 'not_ready', 'no_approval', 'approval_changed', 'content_changed', 'review_rejected', 'ledger_gate'] as const) {
          const kit = await seedKit(), beforeKit = sendCount;
          const mutate = async () => {
            if (['admin_release', 'customer_cancel', 'reviewer_release'].includes(change)) await kit.allocation.update({ state: 'released',
              releaseReason: change === 'admin_release' ? 'admin' : change === 'customer_cancel' ? 'declined' : 'review_rejected' });
            if (change === 'stale_application') await kit.allocation.update({ applicationId: 'synthetic-new-version' });
            if (change === 'authorised' || change === 'delivered') await kit.allocation.update({ state: change });
            if (change === 'expired') await kit.allocation.update({ deliverDeadlineMs: clock });
            if (change === 'no_deadline') await kit.allocation.update({ deliverDeadlineMs: null });
            if (change === 'not_ready') await kit.tailored.update({ status: 'needs_review' });
            if (change === 'no_approval') await kit.tailored.update({ approval: null });
            if (change === 'approval_changed') await kit.tailored.update({ 'approval.contentHash': 'synthetic-other-hash' });
            if (change === 'content_changed') await kit.tailored.update({ contentHash: 'synthetic-other-hash', 'approval.contentHash': 'synthetic-other-hash' });
            if (change === 'review_rejected') await kit.tailored.update({ review: { verdict: 'rejected' } });
            if (change === 'ledger_gate') kitGateReason = 'vacancy_changed';
          };
          if (stage === 'before_dispatch') await mutate();
          else if (stage === 'during_claim') duringClaim = mutate;
          else beforeGuard = mutate;
          await kit.run(); duringClaim = null; beforeGuard = null; kitGateReason = null;
          assert.equal(sendCount, beforeKit + (change === 'delivered' ? 1 : 0), `${stage}: ${change}`);
          for (const entry of [await kit.data(), (await kit.cover.get()).data()!]) {
            if (change === 'delivered' && !entry.document) { assert.equal(entry.status, 'sent', `${stage}: ${change}`); continue; }
            assert.equal(entry.status, 'cancelled', `${stage}: ${change}`); assert.equal(entry.reason, 'kit_unavailable', `${stage}: ${change}`);
          }
          assert.equal((await kit.summary.get()).data()!.status, 'built');
        }
      }
      assert.ok(kitGateCalls > 0, 'kit transport consults the ledger gate');
      console.log('kit transport revalidates allocation and approval for PDF and cover text');
    } finally {
      duringClaim = null; beforeGuard = null; kitGateReason = null;
      if (previousDaily.exists) await dailyConfig.set(previousDaily.data()!); else await dailyConfig.delete();
    }
    // (1) Success commits provider ID, echo guard and ack lookup before mirroring once.
    let item = await seed(); let before = sendCount, mirrorBefore = mirrors.length;
    await item.run(); let data = await item.data();
    assert.equal(data.status, 'sent'); assert.equal(sendCount, before + 1); assert.equal(data.lease, null);
    assert.equal(mirrors.length, mirrorBefore + 1); assert.equal(mirrors.at(-1)!.dryRun, false); assert.ok(data.mirroredAtMs);
    assert.equal((await item.gateway.get()).data()!.sanad.lastSendTextHash, textHash(data.text));
    assert.equal((await item.gateway.get()).data()!.sanad.lastSendAtMs, clock);
    assert.equal((await ackRef(data.providerMessageId).get()).data()!.entryId, item.entry.id);
    assert.equal(data.mirrorPending, undefined, 'a mirrored entry leaves the bounded mirror-retry query');
    await item.run(); assert.equal(mirrors.length, mirrorBefore + 1); assert.equal(sendCount, before + 1);
    {
      const { ASK_REASON, CONSENT_FILE_WAITING, EDIT_NOTED, EDITS_DONE, JOB_SEARCH_HELP, ROUTING_QUESTION, SUBSCRIBE_PROMPT, startPromptAr } = await import('../sanad/funnel/copy');
      const offer = { trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: null }, month: { durationAr: 'شهر', priceEgp: 900 } };
      for (const prompt of [ROUTING_QUESTION, CONSENT_FILE_WAITING, EDIT_NOTED, EDITS_DONE, '٢٥٠ جنيه\n' + SUBSCRIBE_PROMPT, ASK_REASON, 'السعر\n' + startPromptAr(offer), JOB_SEARCH_HELP]) {
        const burst = await seed({ text: prompt });
        const duplicate = await second(burst, { text: prompt });
        const priorClaims = claimCount;
        await burst.run();
        assert.equal((await burst.data()).status, 'sent');
        assert.equal((await duplicate.get()).data()!.reason, 'duplicate_prompt');
        assert.equal(claimCount, priorClaims + 1);
      }
      // The same list again for a message written after they saw it: a repeated answer is better than none.
      const seen = await seed({ text: JOB_SEARCH_HELP }), asked = await second(seen, { text: JOB_SEARCH_HELP, triggerAtMs: clock + 1 });
      await seen.run(); assert.equal((await asked.get()).data()!.status, 'sent');
      const price = 'السعر\n' + startPromptAr(offer), priced = await seed({ text: price }), again = await second(priced, { text: price, triggerAtMs: clock + 1 });
      await priced.run(); assert.equal((await again.get()).data()!.status, 'sent', 'the price asked again after they read it is answered again');
      const renewal = '٧٥٠ جنيه\n' + SUBSCRIBE_PROMPT, renewed = await seed({ text: renewal }), asks = await second(renewed, { text: renewal, triggerAtMs: clock + 1 });
      await renewed.run(); assert.equal((await asks.get()).data()!.status, 'sent', 'so is the renewal price');
      const stale = await seed({ capRecovery: { atMs: clock, stage: 'routing' }, text: ROUTING_QUESTION }, { stage: 'routing' });
      await stale.gateway.update({ lastMessageDirection: 'outbound', messageCount: 2 });
      await stale.run(); assert.equal((await stale.data()).reason, 'recovery_stale');
    }
    // One live question (Dec 26). The replies carry what `commitTurn` stores: the step, and the question the text ends with.
    {
      const { ASK_CV, CONSENT_NOTICE, CONSENT_REASK } = await import('../sanad/funnel/copy');
      const { openAsk } = await import('../sanad/funnel/open-ask');
      const says = (text: string, at: number, stage = 'consent') => { const ask = openAsk(text);
        return { text, stage, turnKey: `turn-${at}`, createdAtMs: at, triggerAtMs: at - 10, notBeforeMs: at, ...(ask ? { ask } : {}) }; };
      const queue = async (first: Awaited<ReturnType<typeof seed>>, n: number, patch: DocumentData) => {
        const ref = track(db.collection('sanad_outbox').doc(first.entry.id.replace(/_0$/, `_${n}`))), { ask: _ask, ...rest } = await first.data();
        await ref.set({ ...rest, status: 'queued', lease: null, attempts: 0, reason: null, ...patch }); return ref;
      };
      const read = async (ref: DocumentReference) => (await ref.get()).data()!;
      const answer = 'الخدمة مجانية لحد هنا.';
      // Yasmin: «موافق» is read, and older «ابعت 1 لو موافق» still wait. What she asked is answered, the question she answered is not asked again.
      const at = clock, yes = await seed(says(CONSENT_REASK, at - 90)), price = await queue(yes, 1, says(`${answer}\n${CONSENT_REASK}`, at - 80)), next = await queue(yes, 2, says(ASK_CV, at - 70, 'awaiting_cv'));
      let claims = claimCount; await yes.run();
      assert.deepEqual([(await yes.data()).status, (await yes.data()).reason, (await yes.data()).askDropped], ['cancelled', 'prompt_superseded', 'newer']);
      assert.deepEqual([(await read(price)).status, (await read(price)).text, (await read(price)).askDropped, (await read(price)).ask], ['sent', answer, 'newer', undefined]);
      assert.deepEqual([(await read(next)).status, (await read(next)).text], ['sent', ASK_CV]); assert.equal(claimCount, claims + 2, 'a dropped question takes no place on the number');
      const kept = (await yes.gateway.get()).data()!.sanad.sent; assert.deepEqual(kept.map((one: { h: string }) => one.h), [answer, ASK_CV].map(textHash)); assert.equal(kept[1].ask.topic, 'work');
      // Amal: she writes line after line. The question waits for the reply to the message she just sent, an answer does not, and nothing waits for long.
      const amal = await seed(says(CONSENT_REASK, clock)), work = track(db.collection('sanad_gateway_work').doc(`work_${amal.entry.id}`));
      await work.set({ status: 'pending', session, gatewayConversationId: amal.gateway.id, createdAtMs: clock, atMs: clock });
      claims = claimCount; await amal.run(); assert.deepEqual([(await amal.data()).status, (await amal.data()).reason], ['queued', 'newer_message']); assert.equal(claimCount, claims);
      await work.update({ nextAttemptAt: clock + 60_000 }); await amal.run(); assert.equal((await amal.data()).status, 'sent', 'a message whose reading failed holds nothing'); await work.update({ nextAttemptAt: null });
      const told = await seed(says(answer, clock)); await work.update({ gatewayConversationId: told.gateway.id }); await told.run(); assert.equal((await told.data()).status, 'sent');
      const long = await seed(says(CONSENT_REASK, clock)); await work.update({ gatewayConversationId: long.gateway.id }); clock += 26_000; await long.run(); assert.equal((await long.data()).status, 'sent');
      // The newer reply lands while this one is being typed: the text goes back, leaves without its question, and the newer one follows in the same run.
      const typed = await seed(says(`${answer}\n${CONSENT_REASK}`, clock)); let once = true, arrived: DocumentReference | null = null;
      beforeGuard = async () => { if (once) { once = false; clock += 100; arrived = await queue(typed, 1, says(ASK_CV, clock, 'awaiting_cv')); } };
      before = sendCount; await typed.run(); beforeGuard = null;
      assert.deepEqual([(await typed.data()).status, (await typed.data()).text, (await typed.data()).askDropped], ['sent', answer, 'newer']);
      assert.equal((await read(arrived!)).status, 'sent', 'a reply written meanwhile does not wait for the next tick'); assert.equal(sendCount, before + 2);
      // The same while the last one is already on the wire.
      const wire = await seed(says(answer, clock)); let late: DocumentReference | null = null;
      duringSend = async () => { duringSend = null; clock += 100; late = await queue(wire, 1, says(CONSENT_NOTICE, clock)); };
      await wire.run(); assert.equal((await read(late!)).status, 'sent');
      // The question is on their screen already: the copy is dropped, and the one they are reading proves this turn's question, so «1» counts.
      const notice = await seed(says(CONSENT_NOTICE, clock - 2)), copy = await queue(notice, 1, says(CONSENT_NOTICE, clock - 1));
      await notice.conv.update({ 'state.processingNotice': { atMs: clock - 1, inboundId: `turn-${clock - 1}`, index: 0, version: openAsk(CONSENT_NOTICE)!.version, sentAtMs: null } });
      before = sendCount; await notice.run(); assert.equal(sendCount, before + 1); assert.equal((await read(copy)).reason, 'duplicate_prompt');
      const proven = (await notice.conv.get()).data()!.state.processingNotice, first = await notice.data();
      assert.equal(proven.firstSentAtMs ?? proven.sentAtMs, first.sentAtMs); assert.equal(proven.messageRef, gatewayMessageRef(session, first.providerMessageId, env));
      // Asked again after they read it: silence would be worse.
      clock += 60_001; const asked = await queue(notice, 2, says(CONSENT_NOTICE, clock)); await notice.run(); assert.equal((await read(asked)).status, 'sent');
      console.log('one live question: stale ones dropped, answers kept, late replies sent in the same run');
      // «بقرا رسايلك وبسمع الفويسات»: 4 of 153 wrote again within seconds, and the only message that said so was dropped (Dec 26). Only what arrives tells them.
      const { AI_NOTICE, ASK_JOB_SEARCH, HELLO, ROUTING_ASK } = await import('../sanad/funnel/copy'), hello = `${HELLO}\n${AI_NOTICE}\n\n${ROUTING_ASK}`;
      const toldAt = async (item: Awaited<ReturnType<typeof seed>>) => (await item.conv.get()).data()!.state.readsToldAtMs, full = `${answer}\n\n${AI_NOTICE}\n\n${ASK_JOB_SEARCH}`, short = `${answer}\n\n${ASK_JOB_SEARCH}`;
      const quick = await seed(says(hello, clock - 90, 'routing'), { stage: 'job_search' }), carries = await queue(quick, 1, says(full, clock - 80, 'job_search'));
      await quick.run({ limit: 1 }); assert.equal((await quick.data()).reason, 'prompt_superseded'); if ((await read(carries)).status === 'queued') assert.equal(await toldAt(quick), undefined);
      await quick.run(); assert.deepEqual([(await read(carries)).status, (await read(carries)).text], ['sent', full]); assert.equal(await toldAt(quick), (await read(carries)).sentAtMs);
      const taken = await seed(says(hello, clock, 'routing'), { seq: 2 }); await taken.run(); assert.equal((await taken.data()).reason, 'owner_changed'); assert.equal(await toldAt(taken), undefined);
      // Both were written before the first arrived, and both arrive: the second says the rest, and still asks its question.
      const both = await seed(says(`السعر مكتوب فوق.\n\n${AI_NOTICE}`, clock - 90, 'job_search'), { stage: 'job_search' }), after = await queue(both, 1, says(full, clock - 80, 'job_search'));
      await both.run(); const at1 = (await both.data()).sentAtMs; assert.equal(await toldAt(both), at1); assert.deepEqual([(await read(after)).status, (await read(after)).text, (await read(after)).askDropped], ['sent', short, undefined]);
      const last = (await both.gateway.get()).data()!.sanad.sent.at(-1); assert.equal(last.ask.topic, 'search'); assert.equal(short.slice(last.ask.at), ASK_JOB_SEARCH); assert.equal((await both.gateway.get()).data()!.sanad.lastSendTextHash, textHash(short));
      // The part of a reply that is left when its question is dropped tells them as well.
      const part = await seed(says(full, clock - 90, 'job_search'), { stage: 'awaiting_cv' }), newer = await queue(part, 1, says(ASK_CV, clock - 80, 'awaiting_cv')); await part.run();
      assert.deepEqual([(await part.data()).text, (await part.data()).askDropped, (await read(newer)).status], [`${answer}\n\n${AI_NOTICE}`, 'newer', 'sent']); assert.equal(await toldAt(part), (await part.data()).sentAtMs);
      // Marked by the version before this one when it was written, and still on its way: it leaves whole.
      const before26 = await seed(says(hello, clock, 'routing'), { stage: 'routing' }); await before26.conv.update({ 'state.readsToldAtMs': clock }); await before26.run(); assert.deepEqual([(await before26.data()).status, (await before26.data()).text], ['sent', hello]);
      console.log('the line about the AI counts only when a message with it arrived, and is said once');
    }
    // The echo guard is written BEFORE the transport call: WhatsApp's fromMe echo can outrun the post-send commit.
    {
      const echo = await seed({ text: 'رد سند قبل الصدى' });
      let guardAtSend: unknown = null;
      duringSend = async () => { guardAtSend = (await echo.gateway.get()).data()!.sanad.lastSendTextHash; };
      await echo.run(); duringSend = null;
      assert.equal(guardAtSend, textHash('رد سند قبل الصدى'));
      assert.equal((await echo.data()).status, 'sent');
    }
    // Stage5a: dry-run questions carry the same dispatch-time fence as real sends.
    runtime.dryRun = true;
    const dryQuestion = await seed();
    const pendingQuestion = { atMs: clock - 10, inboundId: 'turn', index: 0 };
    await dryQuestion.conv.update({ 'state.cardQuestion': pendingQuestion, 'state.offerQuestion': pendingQuestion,
      'state.processingNotice': pendingQuestion, 'state.onboarding': { step: 'apply_consent', retries: 0, answers: {}, question: pendingQuestion } });
    await dryQuestion.run();
    const dryState = (await dryQuestion.conv.get()).data()!.state;
    assert.equal(dryState.cardQuestion.sentAtMs, clock);
    assert.equal(dryState.offerQuestion.sentAtMs, clock);
    assert.equal(dryState.processingNotice.sentAtMs, clock);
    assert.equal(dryState.onboarding.question.sentAtMs, clock);
    runtime.dryRun = false;
    // (2) Dry runs consume neither the shared slot nor the transport.
    runtime.dryRun = true; item = await seed(); before = sendCount; const claimsBefore = claimCount;
    await item.run(); assert.equal((await item.data()).status, 'dry_run');
    assert.equal(sendCount, before); assert.equal(claimCount, claimsBefore); assert.equal(mirrors.at(-1)!.dryRun, true);
    runtime.dryRun = false;
    // Documents share the complete text dispatcher path, including dry mode and final guards.
    {
      runtime.dryRun = true; const doc = await seedDocument(), before = sendCount, claims = claimCount;
      await doc.run(); assert.equal((await doc.data()).status, 'dry_run');
      assert.equal(sendCount, before); assert.equal(claimCount, claims); assert.equal(mirrors.at(-1)!.entry.document?.fileId, doc.fileId);
      runtime.dryRun = false;
      const real = await seedDocument(); await real.run(); assert.equal((await real.data()).status, 'sent');
      // D2 only the sent outbox marker may establish the offered master version.
      const offered = await seedDocument();
      await offered.conv.update({ 'state.master': { status: 'awaiting', version: 2, hash: 'v2', failures: 0, editRounds: 0 } });
      await offered.entry.update({ 'document.masterReview': { version: 2, hash: 'v2' } });
      assert.equal((await offered.conv.get()).data()?.state.master.offered, undefined, 'D2-queued-has-no-offer');
      runtime.dryRun = true; await offered.run(); runtime.dryRun = false;
      assert.equal((await offered.conv.get()).data()?.state.master.offered, undefined, 'D2-dry-run-has-no-offer');
      await offered.entry.update({ status: 'queued', mirroredAtMs: null });
      await offered.run();
      assert.deepEqual((await offered.conv.get()).data()?.state.master.offered, { version: 2, hash: 'v2', sentAtMs: clock,
        messageRef: gatewayMessageRef(session, (await offered.data()).providerMessageId, env) }, 'D2-offer-from-sent-marker');
      const sent = documentSends.find(x => Buffer.from(x.data, 'base64').equals(real.bytes))!;
      assert.deepEqual(Buffer.from(sent.data, 'base64'), real.bytes); assert(!('url' in sent));
      assert.equal(sent.filename, 'Sanad-CV.pdf'); assert.equal(sent.mimetype, 'application/pdf');
      assert.equal(mirrors.at(-1)!.entry.document?.caption, sent.caption);
      const notice = await seed({ text: CONSENT_NOTICE_V1 });
      const pendingNotice = { atMs: clock - 100, inboundId: 'turn' };
      await notice.conv.update({ 'state.processingNotice': pendingNotice });
      await notice.run();
      assert.deepEqual((await notice.conv.get()).data()?.state.processingNotice, { ...pendingNotice, sentAtMs: clock,
        messageRef: gatewayMessageRef(session, (await notice.data()).providerMessageId, env) }, 'consent-notice-delivery-bound-to-message');
      // A delayed outbound from a superseded notice must not replace the current question's reference.
      const superseded = await seed({ text: CONSENT_NOTICE_V1, turnKey: 'older-turn' });
      await superseded.conv.update({ 'state.processingNotice': pendingNotice });
      await superseded.run();
      assert.deepEqual((await superseded.conv.get()).data()?.state.processingNotice, pendingNotice);
      // D4 mutate only after readFileForSubject has returned, at the final runtime refresh.
      for (const revocation of ['file', 'subject', 'subject_changed'] as const) {
        const raced = await seedDocument(), sendsBefore = sendCount;
        const subjectId = (await raced.conv.get()).data()!.subjectId;
        const get = blobStore.get, refresh = deps.runtimeFresh; let read = false;
        blobStore.get = async key => { const value = await get(key); read = true; return value; };
        deps.runtimeFresh = async () => {
          if (read) {
            read = false;
            if (revocation === 'file') await revokeFile(db, raced.fileId, 'test');
            if (revocation === 'subject') await db.doc(`sanad_file_subjects/${subjectId}`).set({ revoked: true });
            if (revocation === 'subject_changed') await raced.conv.update({ subjectId: newSubjectId() });
          }
          return refresh();
        };
        try { await raced.run(); } finally { blobStore.get = get; deps.runtimeFresh = refresh; }
        assert.equal(sendCount, sendsBefore, `D4-final-authorization-${revocation}`);
        assert.equal((await raced.data()).reason, 'file_unavailable');
      }
      const revoked = await seedDocument(); await revokeFile(db, revoked.fileId, 'test');
      const beforeRevoked = sendCount; await revoked.run(); assert.equal((await revoked.data()).status, 'cancelled');
      assert.equal((await revoked.data()).reason, 'file_unavailable'); assert.equal(sendCount, beforeRevoked);
      const missing = await seedDocument(); await db.doc(`sanad_files/${missing.fileId}`).delete(); await missing.run();
      assert.equal((await missing.data()).reason, 'file_unavailable'); assert.equal(sendCount, beforeRevoked);
      {
        // Audit #12 (Dec 21): a lost master review PDF is recorded on the funnel and its outage retry is due now,
        // so the tick re-renders and resends it (the funnel bounds the resends and then hands off).
        const lostReview = await seedDocument();
        await lostReview.conv.update({ 'state.owner': 'sanad', 'state.stage': 'cv_review',
          'state.master': { status: 'awaiting', hash: 'synthetic-review', version: 3, editRounds: 0, failures: 0 } });
        await lostReview.entry.update({ 'document.masterReview': { version: 3, hash: 'synthetic-review' } });
        await db.doc(`sanad_files/${lostReview.fileId}`).delete(); await lostReview.run();
        assert.equal((await lostReview.data()).reason, 'file_unavailable'); assert.equal(sendCount, beforeRevoked);
        const st = (await lostReview.conv.get()).data()!.state;
        assert.equal(st.master.deliveryLost.count, 1); assert.equal(st.master.deliveryLost.hash, 'synthetic-review');
        assert.equal(st.outageRetry.kind, 'master'); assert.equal(typeof st.outageRetry.dueAtMs, 'number');
        // A different (older) review version is not this master's loss.
        const stale = await seedDocument();
        await stale.conv.update({ 'state.owner': 'sanad', 'state.stage': 'cv_review',
          'state.master': { status: 'awaiting', hash: 'synthetic-newer', version: 4, editRounds: 0, failures: 0 } });
        await stale.entry.update({ 'document.masterReview': { version: 3, hash: 'synthetic-review' } });
        await db.doc(`sanad_files/${stale.fileId}`).delete(); await stale.run();
        assert.equal((await stale.conv.get()).data()!.state.master.deliveryLost, undefined);
      }
      const ambiguous = await seedDocument(); sendError = new Error('fake timeout'); await ambiguous.run(); sendError = null;
      assert.equal((await ambiguous.data()).status, 'needs_review'); const afterAmbiguous = sendCount;
      await ambiguous.run(); assert.equal(sendCount, afterAmbiguous);
      const denied = await seedDocument(); slot = { allowed: false, reason: 'number_cap_reached' };
      await denied.run(); slot = { allowed: true, reason: 'ok' }; assert.equal((await denied.data()).status, 'denied');
      assert.equal(sendCount, afterAmbiguous);
      const stopped = await seedDocument(); beforeGuard = async () => { await stopped.gateway.update({ 'sanad.stopInboundAtMs': clock }); };
      await stopped.run(); beforeGuard = null; assert.equal((await stopped.data()).reason, 'stopped'); assert.equal(sendCount, afterAmbiguous);
      const revokedAtCall = await seedDocument(); beforeGuard = async () => { await revokeFile(db, revokedAtCall.fileId, 'test'); };
      await revokedAtCall.run(); beforeGuard = null; assert.equal((await revokedAtCall.data()).reason, 'file_unavailable');
      assert.equal(sendCount, afterAmbiguous);
    }
    // (3,4) Owner sequence and inbound STOP barriers. The later confirmation remains sendable.
    item = await seed({}, { seq: 2 }); before = sendCount; await item.run();
    assert.equal((await item.data()).reason, 'owner_changed'); assert.equal(sendCount, before);
    item = await seed({}, { stopRequestedAtMs: null }); await item.gateway.update({ optedOut: true });
    before = sendCount; await item.run(); assert.equal((await item.data()).reason, 'opted_out'); assert.equal(sendCount, before);
    item = await seed({}, { stopRequestedAtMs: clock - 50 }); await item.gateway.update({ optedOut: true });
    const confirmation = await second(item, { text: 'STOPPED', createdAtMs: clock - 10, triggerAtMs: clock - 50, control: 'stop' });
    await item.run(); assert.equal((await item.data()).reason, 'stopped'); assert.equal((await confirmation.get()).data()!.status, 'sent');
    // A STOP they took back still holds everything written before it; the answer to the return goes out.
    item = await seed({ createdAtMs: clock - 60, triggerAtMs: clock - 60 }, { lastStopAtMs: clock - 50 }); await item.gateway.update({ optedOut: false });
    const returned = await second(item, { text: 'BACK', createdAtMs: clock - 10, triggerAtMs: clock - 40 });
    await item.run(); assert.equal((await item.data()).reason, 'stopped'); assert.equal((await returned.get()).data()!.status, 'sent');
    // X1: a late-processed old turn is fenced by the triggering message, including exact equality.
    for (const control of ['stop', 'erasure'] as const) {
      const inboundField = control === 'stop' ? 'stopInboundAtMs' : 'erasureInboundAtMs';
      const requestedField = control === 'stop' ? 'stopRequestedAtMs' : 'erasureRequestedAtMs';
      item = await seed({ createdAtMs: clock, triggerAtMs: clock - 200 },
        { [inboundField]: clock - 100, [requestedField]: clock - 50 });
      const confirm = await second(item, { createdAtMs: clock + 1, triggerAtMs: clock - 100, control });
      before = sendCount; await item.run();
      assert.equal((await item.data()).status, 'cancelled');
      assert.equal((await item.data()).reason, control === 'stop' ? 'stopped' : 'erased');
      assert.equal((await confirm.get()).data()!.status, 'sent'); assert.equal(sendCount, before + 1);
      // The inbound timestamp wins over a later processing timestamp.
      item = await seed({ createdAtMs: clock, triggerAtMs: clock - 75 },
        { [inboundField]: clock - 100, [requestedField]: clock - 50 });
      await item.run(); assert.equal((await item.data()).status, 'sent');
    }
    // Legacy entries retain their createdAtMs fallback.
    item = await seed({}, { erasureRequestedAtMs: clock });
    await item.entry.update({ triggerAtMs: null }); await item.run(); assert.equal((await item.data()).reason, 'erased');
    // (5) Concurrent dispatchers cannot both send the same entry, nor send entry 1 while 0 is in-flight.
    item = await seed(); before = sendCount;
    await Promise.all([item.run(), item.run()]); assert.equal(sendCount, before + 1);
    item = await seed(); const next = await second(item); before = sendCount;
    let enter!: () => void, leave!: () => void;
    const entered = new Promise<void>(r => { enter = r; }), release = new Promise<void>(r => { leave = r; });
    duringSend = async () => { enter(); await release; };
    const firstRun = item.run({ limit: 1 }); await entered;
    await item.run(); assert.equal(sendCount, before + 1); assert.equal((await next.get()).data()!.status, 'queued');
    leave(); await firstRun; duringSend = null; await item.run(); assert.equal(sendCount, before + 2);
    // (6) An expired transport lease is ambiguous forever and cancels its queued siblings.
    item = await seed({ status: 'sending', lease: { owner: 'dead-process', untilMs: clock - 1 } });
    const recoveredSibling = await second(item, { status: 'queued', lease: null }); before = sendCount; await item.run();
    assert.equal((await item.data()).status, 'needs_review'); assert.equal((await item.gateway.get()).data()!.sanad.owner, 'human');
    assert.equal((await recoveredSibling.get()).data()!.status, 'cancelled'); assert.equal(sendCount, before);
    // Recovery racing an in-flight acceptance fences off the old sender's completion too.
    item = await seed(); before = sendCount;
    duringSend = async () => { clock += 90_001; await item.run(); };
    await item.run(); duringSend = null;
    assert.equal((await item.data()).status, 'needs_review'); await item.run(); assert.equal(sendCount, before + 1);
    // (7,8,12) Holds stop the entire conversation, including a later entry of the same turn.
    item = await seed(); const heldSibling = await second(item); slot = { allowed: false, reason: 'number_halted_after_failures' };
    before = sendCount; await item.run(); data = await item.data();
    assert.equal(data.status, 'queued'); assert.equal(data.notBeforeMs, clock + 10 * 60_000); assert.equal(sendCount, before);
    assert.equal((await heldSibling.get()).data()!.status, 'queued'); assert.equal((await heldSibling.get()).data()!.attempts, 0);
    slot = { allowed: true, reason: 'ok' }; item = await seed(); await sessionRef.update({ status: 'STOPPED' });
    await item.run(); assert.equal((await item.data()).reason, 'session_down'); assert.equal((await item.data()).notBeforeMs, clock + 5 * 60_000);
    await sessionRef.update({ status: 'WORKING' }); clock += 5 * 60_000; await item.run(); assert.equal((await item.data()).status, 'sent');
    // Codex review 17: a retried card that waited for its session past midnight wakes nobody; it leaves at eight.
    { const was = clock, day = businessYmd(clock + 86_400_000); item = await seed({ dayOnly: true }); before = sendCount;
      clock = cairoAt(day, '00:03'); await item.run(); assert.equal(sendCount, before);
      assert.equal((await item.data()).reason, 'quiet_hours'); assert.equal((await item.data()).notBeforeMs, cairoAt(day, '08:00'));
      // Codex review 18: a reply they are waiting for tonight does not wait behind it.
      const tonight = await second(item, { dayOnly: false, notBeforeMs: clock, reason: null }); await item.run(); assert.equal((await tonight.get()).data()!.status, 'sent'); assert.equal((await item.data()).status, 'queued');
      clock = cairoAt(day, '08:00'); await item.run(); assert.equal((await item.data()).status, 'sent'); clock = was; }
    // (9) A reply cap denial hands off and cancels all other queued entries.
    item = await seed(); const deniedSibling = await second(item); slot = { allowed: false, reason: 'sanad_reply_cap_reached_300/300' };
    before = sendCount; await item.run(); assert.equal((await item.data()).status, 'denied'); assert.equal(sendCount, before);
    assert.equal((await item.gateway.get()).data()!.sanad.reason, 'send_denied');
    // Campaign 2026-12-22: the capped chat is escalated with a pinned note, so the team sees the waiting customer.
    assert.equal((await item.gateway.get()).data()!.escalated, true);
    assert.equal((await item.gateway.get()).data()!.escalationReason, 'sanad:reply_cap');
    assert.equal((await item.gateway.collection('notes').get()).docs.filter(d => d.id.startsWith('sanad_cap_')).length, 1);
    assert.equal((await deniedSibling.get()).data()!.status, 'cancelled'); slot = { allowed: true, reason: 'ok' };
    // (10) Definite 4xx versus ambiguous transport rejection; neither is resent.
    for (const [error, status] of [[Object.assign(new Error('sendText failed: HTTP 422 invalid'), { status: 422 }), 'failed'],
      [new Error('sendText failed: HTTP 422 without status'), 'needs_review'],
      [Object.assign(new Error('aborted'), { name: 'AbortError' }), 'needs_review']] as const) {
      item = await seed(); sendError = error; before = sendCount; const failuresBefore = failures.length;
      await item.run(); assert.equal((await item.data()).status, status); assert.equal(failures.length, failuresBefore + 1);
      assert.equal(failures.at(-1), 'sanad_reply'); assert.equal((await item.gateway.get()).data()!.sanad.owner, 'human');
      sendError = null; await item.run(); assert.equal(sendCount, before + 1);
    }
    // S-36: a 5xx body mentioning a 4xx is ambiguous and retains its proactive reservation.
    item = await seed({ kind: 'proactive' }); before = sendCount;
    sendError = Object.assign(new Error('sendText failed: HTTP 500 — upstream reported HTTP 422'), { status: 500 });
    await item.run(); data = await item.data();
    assert.equal(data.status, 'needs_review'); assert.equal(data.reason, 'transport_ambiguous');
    const reserved = (await item.daily.get()).data()!;
    assert.ok(reserved.reserved[item.entry.id]); assert.ok(reserved.reservedTurns[item.entry.id]);
    sendError = null; await item.run(); assert.equal(sendCount, before + 1);
    assert.ok((await item.daily.get()).data()!.reserved[item.entry.id]);
    // (11) Early ack races the success transaction; late/repeat/out-of-order/error semantics.
    item = await seed(); const earlyId = `provider-${session}-${sendCount + 1}`;
    duringSend = async () => { await ack(earlyId, 2); assert.equal((await ackRef(earlyId).get()).data()!.early, true); };
    await item.run(); duringSend = null; data = await item.data(); assert.equal(data.ack.level, 2);
    assert.equal((await ackRef(earlyId).get()).data()!.early, false);
    await ack(earlyId, 3, clock + 1); await ack(earlyId, 3, clock + 1); await ack(earlyId, 2, clock + 2); await ack(earlyId, -1, clock + 3);
    data = await item.data(); assert.equal(data.ack.level, 3); assert.equal(data.ackError, undefined);
    assert.equal((await ackRef(earlyId).get()).data()!.history.length, 4);
    const unknownSession = `${session}-unknown`, unknownId = 'unknown';
    const collectionCount = (await db.collection('sanad_outbox_acks').get()).size;
    await ack(unknownId, 2, clock, unknownSession);
    assert.equal((await db.collection('sanad_outbox_acks').get()).size, collectionCount);
    assert.equal((await ackRef(unknownId, unknownSession).get()).exists, false);
    const expiredSession = `${session}-expired`; markSessionInflight(expiredSession, clock - 60_001);
    await ack('expired', 2, clock, expiredSession); assert.equal((await ackRef('expired', expiredSession).get()).exists, false);
    // (13) Paid + consent are mandatory, and the third proactive message is cancelled for this day.
    item = await seed({ kind: 'proactive' }); await item.conv.update({ 'state.paid': null }); before = sendCount;
    await item.run(); assert.equal((await item.data()).reason, 'no_opt_in'); assert.equal(sendCount, before);
    item = await seed({ kind: 'proactive' }); await item.conv.update({ 'state.consent': null });
    await item.run(); assert.equal((await item.data()).reason, 'no_opt_in');
    item = await seed({ kind: 'proactive' }); const proactive2 = await second(item);
    const proactive3 = track(db.collection('sanad_outbox').doc(item.entry.id.replace(/_0$/, '_2')));
    await proactive3.set({ ...await item.data(), index: 2 }); before = sendCount; await item.run();
    assert.equal(sendCount, before + 2); assert.equal((await proactive2.get()).data()!.status, 'sent');
    assert.equal((await proactive3.get()).data()!.reason, 'customer_daily_cap'); assert.equal((await item.daily.get()).data()!.count, 2);
    // Reservations serialize the daily allowance even across two gateway conversations for one customer.
    const customer = await seed({ kind: 'proactive' }), alternate = await seed({ kind: 'proactive' });
    await alternate.entry.update({ convId: customer.conv.id }); await customer.daily.set({ count: 1 }); before = sendCount;
    await Promise.all([customer.run(), alternate.run()]);
    assert.equal(sendCount, before + 1); assert.equal((await customer.daily.get()).data()!.count, 2);
    // Min-gap retries sleep through the injected clock, then repeat every fresh check.
    item = await seed(); let slotCalls = 0;
    const gapDeps = { ...deps, claimSlot: async () => ++slotCalls === 1 ? { allowed: false, reason: 'number_min_gap' } : { allowed: true, reason: 'ok' } };
    await dispatch(gapDeps, { gatewayConversationId: item.gateway.id, budgetMs: 10_000 });
    assert.equal((await item.data()).status, 'sent'); assert.equal((await item.data()).attempts, 2);
    // STOP / ownership / runtime / opt-in changes during slot claim are caught by the final checks.
    for (const change of ['stop', 'erasure', 'owner', 'kill', 'opt_in', 'down'] as const) {
      item = await seed({ kind: change === 'opt_in' ? 'proactive' : 'reply' }); before = sendCount;
      duringClaim = async () => {
        if (change === 'stop') await item.gateway.update({ 'sanad.stopRequestedAtMs': clock });
        if (change === 'erasure') await item.gateway.update({ 'sanad.erasureRequestedAtMs': clock });
        if (change === 'owner') await item.gateway.update({ 'sanad.seq': 2 });
        if (change === 'kill') runtime.killed = true;
        if (change === 'opt_in') await item.conv.update({ 'state.consent': null });
        if (change === 'down') await sessionRef.update({ status: 'STOPPED' });
      };
      await item.run(); assert.equal(sendCount, before); duringClaim = null; runtime.killed = false; await sessionRef.update({ status: 'WORKING' });
    }
    // X2: the fake transport's hook models presence/typing before the final guard, not an HTTP POST.
    for (const change of ['stop', 'erasure', 'owner', 'halt', 'kill', 'dry', 'down', 'session_off', 'opted_out'] as const) {
      item = await seed({ kind: 'proactive' }); before = sendCount;
      const haltedUntilMs = clock + 123_456;
      beforeGuard = async () => {
        if (change === 'stop') await item.gateway.update({ 'sanad.stopInboundAtMs': clock, 'sanad.stopRequestedAtMs': clock });
        if (change === 'erasure') await item.gateway.update({ 'sanad.erasureInboundAtMs': clock, 'sanad.erasureRequestedAtMs': clock });
        if (change === 'owner') await item.gateway.update({ 'sanad.seq': 2 });
        if (change === 'halt') await healthRef.set({ haltedUntilMs });
        if (change === 'kill') runtime.killed = true;
        if (change === 'dry') runtime.dryRun = true;
        if (change === 'down') await sessionRef.update({ status: 'STOPPED' });
        if (change === 'session_off') await gateRef.update({ mode: 'off' });
        if (change === 'opted_out') await item.gateway.update({ optedOut: true });
      };
      const failuresBefore = failures.length, mirrorsBefore = mirrors.length;
      const result = await item.run(); data = await item.data(); beforeGuard = null;
      assert.equal(sendCount, before, 'guard prevents POST'); assert.equal(result.sent, 0);
      assert.equal(failures.length, failuresBefore); assert.equal(mirrors.length, mirrorsBefore);
      assert.equal(data.status, ['halt', 'kill', 'dry', 'down', 'session_off'].includes(change) ? 'queued' : 'cancelled');
      assert.equal(data.lease, null);
      assert.equal(Object.keys((await item.daily.get()).data()?.reserved ?? {}).length, 0, 'abort releases the proactive reservation');
      if (change === 'stop') assert.equal(data.reason, 'stopped');
      if (change === 'halt') { assert.equal(data.notBeforeMs, haltedUntilMs); assert.equal(result.held, 1); }
      runtime.killed = false; runtime.dryRun = false;
      await healthRef.delete(); await sessionRef.update({ status: 'WORKING' }); await gateRef.update({ mode: 'transfer_only' });
    }
    // X3: an existing health halt holds before claiming a number slot, until its exact expiry.
    item = await seed(); const haltUntil = clock + 234_567, claimsBeforeHalt = claimCount; before = sendCount;
    await healthRef.set({ haltedUntilMs: haltUntil });
    const halted = await item.run(); data = await item.data();
    assert.equal(halted.held, 1); assert.equal(data.status, 'queued'); assert.equal(data.notBeforeMs, haltUntil);
    assert.equal(claimCount, claimsBeforeHalt); assert.equal(sendCount, before);
    clock = haltUntil; await item.run(); assert.equal((await item.data()).status, 'sent'); await healthRef.delete();
    // Provider /me state persists only normalized enforcement fields and never shortens another halt.
    {
      const { normalizeReachoutTimelock, persistReachoutTimelock } = await import('../gateway/waha-timelock');
      const endsAtMs = clock + 60_000, strongerHalt = clock + 120_000;
      const lock = normalizeReachoutTimelock({ me: { reachoutTimelock: {
        isActive: true, timeEnforcementEnds: new Date(endsAtMs).toISOString(), privateProviderBody: 'never persisted',
      } } })!;
      await healthRef.set({ haltedUntilMs: strongerHalt });
      await persistReachoutTimelock(db, session, lock, clock);
      assert.deepEqual((await sessionRef.get()).data()!.reachoutTimelock, { isActive: true, endsAtMs });
      assert.equal((await sessionRef.get()).data()!.status, 'WORKING');
      assert.equal((await healthRef.get()).data()!.haltedUntilMs, strongerHalt);
      await persistReachoutTimelock(db, session, { isActive: false, endsAtMs: null }, clock);
      assert.equal((await healthRef.get()).data()!.haltedUntilMs, strongerHalt);
      await healthRef.delete();
    }
    // WA-1: WORKING with a timelock holds text/files, including a lock arriving during typing.
    for (const document of [false, true]) {
      for (const finalGuard of [false, true]) {
        const locked = document ? await seedDocument() : await seed(), sendsBefore = sendCount;
        await locked.entry.update({ kind: 'proactive' });
        const endsAtMs = clock + 123_456;
        const lock = async () => { await sessionRef.update({ reachoutTimelock: { isActive: true, endsAtMs } }); };
        if (finalGuard) beforeGuard = lock; else await lock();
        const result = await locked.run(); beforeGuard = null;
        assert.equal(result.held, 1, 'active timelock holds WORKING session');
        assert.equal(sendCount, sendsBefore); assert.equal((await locked.data()).status, 'queued');
        assert.equal((await locked.data()).reason, 'reachout_timelock');
        assert.equal((await locked.data()).notBeforeMs, endsAtMs);
        clock = endsAtMs; await locked.run(); assert.equal((await locked.data()).status, 'sent', 'deadline releases hold');
        await sessionRef.update({ reachoutTimelock: { isActive: false, endsAtMs: null } });
      }
    }
    // PASSKEY_REQUIRED always waits for a human, even without a timelock.
    for (const document of [false, true]) {
      const passkey = document ? await seedDocument() : await seed(), sendsBefore = sendCount;
      await sessionRef.update({ status: 'PASSKEY_REQUIRED' });
      await passkey.run(); assert.equal(sendCount, sendsBefore); assert.equal((await passkey.data()).reason, 'session_down');
      assert.equal((await passkey.data()).status, 'queued');
      await sessionRef.update({ status: 'WORKING' });
    }
    // Definite provider rejections hold outreach on that number and never retry immediately.
    for (const code of [463, 475] as const) for (const document of [false, true]) {
      const rejected = document ? await seedDocument() : await seed(), sendsBefore = sendCount;
      const endsAtMs = clock + 180_000, failuresBefore = failures.length;
      sendError = Object.assign(new Error('synthetic enforcement rejection'), {
        status: 422, providerCode: code, reachoutTimelock: { isActive: true, endsAtMs },
      });
      const result = await rejected.run(); sendError = null;
      assert.equal(result.held, 1); assert.equal(result.failed, 0); assert.equal(result.needsReview, 0);
      assert.equal((await rejected.data()).status, 'queued');
      assert.equal((await rejected.data()).reason, code === 463 ? 'reachout_timelock' : 'message_capped');
      assert.equal((await rejected.data()).notBeforeMs, endsAtMs);
      assert.equal((await healthRef.get()).exists, false, 'Sanad restrictions do not halt conversation replies');
      const { decideSendSlot } = await import('../gateway/gateway-autosend');
      assert.equal(decideSendSlot({ day: {}, health: (await healthRef.get()).data() ?? {} },
        { session, kind: 'ai', dailyCap: 80, minGapMs: 0 }, clock).allowed, true, 'sales AI replies remain eligible');
      assert.equal((await sessionRef.get()).data()!.sanadRestriction.endsAtMs, endsAtMs);
      assert.equal((await rejected.gateway.get()).data()!.sanad.owner, 'sanad');
      assert.equal(failures.length, failuresBefore); await rejected.run(); assert.equal(sendCount, sendsBefore + 1);
      const blocked = await seed({ kind: 'proactive' }); await blocked.run(); assert.equal(sendCount, sendsBefore + 1);
      const reply = document ? await seedDocument() : await seed();
      assert.equal((await reply.run()).sent, 1, 'a new conversation reply on the same number remains eligible');
      assert.equal((await reply.data()).status, 'sent');
      assert.equal((await sessionRef.get()).data()!.sanadRestriction.active, true, 'reply does not lift the outreach hold');
      assert.equal((await healthRef.get()).exists, false);
      // An independent manual halt still blocks replies.
      await healthRef.set({ haltedByKind: 'manual', haltedUntilMs: endsAtMs + 60_000 });
      const manualBlocked = await seed(); await manualBlocked.run();
      assert.equal((await manualBlocked.data()).reason, 'number_halted');
      assert.equal(sendCount, sendsBefore + 2);
      await manualBlocked.entry.update({ status: 'cancelled' }); await healthRef.delete();
      const other = `${session}-other`, healthy = await seed({ session: other });
      await track(db.doc(`gateway_sessions/${other}`)).set({ status: 'WORKING' });
      await track(db.doc(`sanad_gateway_sessions/${other}`)).set({ mode: 'transfer_only' });
      await dispatch({ ...deps, env: { ...env, SANAD_GATEWAY_SESSIONS: `${session},${other}` } },
        { gatewayConversationId: healthy.gateway.id });
      assert.equal((await healthy.data()).status, 'sent', 'another number remains usable');
      ackRef((await healthy.data()).providerMessageId, other);
      clock = endsAtMs; await rejected.run(); assert.equal((await rejected.data()).status, 'sent');
      await sessionRef.update({ reachoutTimelock: { isActive: false, endsAtMs: null } }); await healthRef.delete();
    }
    // A 5xx mentioning 463 is still ambiguous: never queue it for an automatic resend.
    item = await seed(); before = sendCount;
    sendError = Object.assign(new Error('HTTP 500 upstream code 463'), { status: 500, providerCode: 463 });
    await item.run(); sendError = null; assert.equal((await item.data()).status, 'needs_review');
    await item.run(); assert.equal(sendCount, before + 1);
    assert.equal((await sessionRef.get()).data()!.sanadRestriction.active, true, 'ambiguous enforcement also pauses proactive sends');
    const afterAmbiguousLock = await seed({ kind: 'proactive' }); await afterAmbiguousLock.run(); assert.equal(sendCount, before + 1);
    await sessionRef.update({ sanadRestriction: null, reachoutTimelock: { isActive: false, endsAtMs: null } }); await healthRef.delete();
    // X4: a missing production pepper fails closed before touching any outbox claim.
    item = await seed(); before = sendCount; const claimsBeforePepper = claimCount;
    const noPepper = await dispatch({ ...deps, env: { NODE_ENV: 'production', SANAD_GATEWAY_SESSIONS: session } },
      { gatewayConversationId: item.gateway.id });
    assert.deepEqual(noPepper, { sent: 0, dryRun: 0, cancelled: 0, denied: 0, failed: 0, needsReview: 0, held: 0, mirrored: 0 });
    assert.equal(sendCount, before); assert.equal(claimCount, claimsBeforePepper);
    assert.equal((await item.data()).status, 'queued'); assert.equal((await item.data()).attempts, 0);
    // Mirror outage is retried without another slot claim or send.
    item = await seed(); mirrorError = true; await item.run(); data = await item.data(); assert.equal(data.status, 'sent');
    assert.equal(data.mirroredAtMs, undefined); before = sendCount; const claimBeforeRetry = claimCount;
    mirrorError = false; await item.run(); assert.equal(sendCount, before); assert.equal(claimCount, claimBeforeRetry); assert.ok((await item.data()).mirroredAtMs);
    // A missing provider ID is accepted once and still mirrored.
    item = await seed(); await dispatch({ ...deps, send: async (_s, _a, _t, beforeSend) => {
      if (!await beforeSend()) return { aborted: true }; sendCount++; return null;
    } }, { gatewayConversationId: item.gateway.id });
    assert.equal((await item.data()).providerMessageId, null); assert.equal(mirrors.at(-1)!.providerMessageId, null);
    // The real save layer adds private/dry metadata without taking human ownership.
    const { saveGatewayOutboundMessage } = await import('../gateway/save');
    item = await seed(); const mirrorId = `sanad_${item.entry.id}`;
    const messageRef = track(db.collection('gateway_messages').doc(`waha:${session}:${mirrorId}`));
    await saveGatewayOutboundMessage({ session, brandId: 'test', conversationId: item.gateway.id, customerPhone: '201001234567',
      text: 'رسالة خاصة', providerMessageId: mirrorId, sentBy: 'sanad-system', sentByName: 'سند', automated: true,
      privacy: 'sanad', sanadDryRun: true }, { db, assignConversation: async () => { throw new Error('must not take ownership'); },
      supersedeGatewaySuggestions: async () => {} });
    const message = (await messageRef.get()).data()!;
    assert.equal(message.privacy, 'sanad'); assert.equal(message.sanadDryRun, true); assert.equal(message.automated, true);
    assert.equal((await item.gateway.get()).data()!.sanad.seq, 1); assert.equal((await item.gateway.get()).data()!.sanad.owner, 'sanad');
    // Campaign 2026-12-22: a backlog leaves in waiting order, not document-id order; daily messages wait for replies.
    {
      const at = (minutes: number) => clock - minutes * 60_000, order: string[] = [];
      const newer = await seed({ text: 'أحدث', createdAtMs: at(60) }), daily = await seed({ text: 'يومي', kind: 'proactive', createdAtMs: at(120) });
      const older = await seed({ text: 'أقدم', createdAtMs: at(90) });
      await dispatch({ ...deps, send: async (_s, _a, text, beforeSend) => {
        if (!await beforeSend()) return { aborted: true }; order.push(text); return null;
      } }, { limit: 2 });
      assert.deepEqual(order, ['أقدم', 'أحدث']);
      assert.equal((await older.data()).status, 'sent'); assert.equal((await newer.data()).status, 'sent');
      assert.equal((await daily.data()).status, 'queued');
    }
    assert.ok(successes > 0);
    console.log('Passed gateway dispatcher and durable ack emulator scenarios (13 required cases + safety races/retries)');
  } finally {
    // Only unique fixture documents are removed; no global emulator reset.
    for (const ref of refs.values()) await ref.delete();
    await db.terminate(); await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
