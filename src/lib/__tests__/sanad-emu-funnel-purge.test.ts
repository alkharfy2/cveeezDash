import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { buildGatewayConversationId, gatewayDedupKey } from '../gateway/normalize';
import type { WahaMessagePayload, WahaWebhookEnvelope } from '../types/gateway';
import { fakeProvider } from '../sanad/llm/fake';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { runFunnelTurn, storeInboundFile, type FunnelTurnDeps } from '../sanad/funnel/runner';
import { conversationRef, acquireLease, releaseLease, ensureConversation } from '../sanad/funnel/store';
import { runSanadPurge, purgeConversation, RETENTION_DAYS } from '../sanad/funnel/purge';
import { initialFunnelState } from '../sanad/funnel/engine';
import type { CvExtractionRaw } from '../sanad/funnel/extract';
import type { FunnelInput, InboundMessage } from '../sanad/funnel/types';
import { sanadLog } from '../sanad/redact';
import { masterServices } from '../sanad/funnel/master-services';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { readMaster, saveMasterVersion } from '../sanad/cv/store';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { textPart } from './sanad-cv-helpers';
import { tinyPdf } from './sanad-funnel-fixtures';

const NOW = Date.parse('2026-11-22T12:00:00Z'), DAY = 86_400_000;
const raw: CvExtractionRaw = {
  isCv: true, track: 'accounting', roleIds: ['acc_cost'], years: 5, cityText: 'مدينة نصر',
  gender: 'male', militaryStatus: null, nationality: null, certificates: [], skills: ['excel'],
  currentEmployer: null, summaryAr: 'محاسب تجريبي', facts: [{ type: 'role', valueAr: 'محاسب تكاليف' }],
};

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', 'Skipped funnel purge: FIRESTORE_EMULATOR_HOST not set'); return;
  }
  const projectId = `demo-sanad-purge-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId }), db = getFirestore(app);
  await db.doc('sanad_test/warmup').get();
  // save.ts uses the default app; import it only after Firestore has warmed up under the guard.
  const { saveHistoricalGatewayMessage, saveGatewayInboundMessage } = await import('../gateway/save');
  const blobStore = memoryBlobStore(), provider = fakeProvider(raw);
  const deps: FunnelTurnDeps = { db, blobStore, search: null,
    env: { NODE_ENV: 'test', SANAD_ID_PEPPER: 'purge-test-only-'.repeat(3) },
    runtime: { enabled: true, killed: false, dryRun: true },
    llm: { providersFor: () => [provider], transcribersFor: () => [] } };
  let clock = NOW, serial = 0;
  const req = (label: string, input: FunnelInput) => ({ transport: 'sim' as const, chatKey: label, numberKey: label,
    sim: { staffUid: 'purge-test', label }, input });
  async function turn(label: string, input: FunnelInput) {
    const result = await runFunnelTurn({ ...deps, nowMs: clock }, req(label, input));
    assert.equal(result.status, 'ok');
    if (result.status !== 'ok') throw new Error('Turn did not complete');
    return result;
  }
  async function send(label: string, text: string, patch: Partial<InboundMessage> = {}) {
    ++clock;
    return turn(label, { kind: 'inbound', adLead: false,
      message: { id: `msg-${++serial}`, atMs: clock, kind: 'text', text, file: null, ...patch } });
  }
  async function build(label: string, days: number) {
    clock = NOW - days * DAY - 1000;
    const first = await send(label, 'بدور على شغل');
    const ref = conversationRef(db, first.convId);
    const original = (await ref.get()).data()!;
    await send(label, 'كمل');
    await send(label, 'موافق');
    const file = await storeInboundFile(deps, { convId: first.convId, subjectId: original.subjectId,
      bytes: tinyPdf(), mimeType: 'application/pdf' });
    assert.ok(file.file?.fileId);
    await send(label, '', file);
    const card = await send(label, '1');
    assert.equal(card.state.preview?.status, 'none');
    await send(label, 'اشترك');
    return { label, convId: first.convId, ref, subjectId: original.subjectId as string,
      fileId: file.file!.fileId, numberHash: original.numberHash as string };
  }
  const zeros = { retention: 0, erasure: 0, files: 0, gatewayMessages: 0, skippedBusy: 0, errors: 0, gmailRevoked: 0, oauthCleaned: 0, reviewAccessesCleaned: 0, fileAccessesCleaned: 0 };
  try {
    assert.equal(RETENTION_DAYS, 89);
    const recent = await build('recent', 88), old = await build('old', 90), paid = await build('paid', 120);
    const before = (await old.ref.get()).data()!;
    const evidence = async (convId: string, collection: string) => (await db.collection(collection).where('convId', '==', convId).get()).size;
    const consents = await evidence(old.convId, 'sanad_consents'), events = await evidence(old.convId, 'sanad_funnel_events');
    assert.ok(consents > 0 && events > 0);
    assert.ok((await old.ref.collection('messages').get()).size > 0);
    const handoffs = await db.collection('sanad_handoffs').where('convId', '==', old.convId).get();
    assert.ok(handoffs.docs[0].data().noteAr.length > 0);
    clock = NOW - DAY;
    await turn(paid.label, { kind: 'activated', activationId: 'paid-activation', by: 'staff-test', atMs: clock });
    await db.doc(`sanad_subscriptions/${paid.convId}`).set({ status: 'active', endsAtMs: NOW + DAY, expiredAtMs: null });
    const paidBefore = (await paid.ref.get()).data()!;
    assert.ok(paidBefore.state.lastGenuineInboundMs < NOW - 120 * DAY);

    // An activation input does not move the genuine inbound clock. Stopped conversations reject it;
    // current subscription entitlements are exempt from retention.
    const inactive = await build('ignored-activation', 95);
    await send(inactive.label, 'STOP');
    const idleBefore = (await inactive.ref.get()).data()!;
    assert.equal(idleBefore.state.stage, 'stopped');
    clock = NOW - DAY;
    await turn(inactive.label, { kind: 'activated', activationId: 'ignored', by: 'staff-test', atMs: clock });
    assert.equal((await inactive.ref.get()).data()?.state.lastGenuineInboundMs, idleBefore.state.lastGenuineInboundMs);
    assert.equal((await inactive.ref.get()).data()?.state.paid, null);

    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), { ...zeros, retention: 2, files: 2 });
    const after = (await old.ref.get()).data()!;
    assert.deepEqual(after.state, { ...initialFunnelState({ nowMs: NOW, synthetic: before.state.synthetic }), preview: before.state.preview });
    assert.notEqual(after.subjectId, old.subjectId);
    assert.deepEqual(after.revokedSubjects, []); assert.equal(after.purge, null);
    assert.equal(after.purgedAtMs, NOW); assert.equal(after.purgeReason, 'retention');
    assert.equal((await old.ref.collection('messages').get()).size, 0);
    assert.equal((await old.ref.collection('inbound').get()).size, 0);
    const purgedFile = (await db.doc(`sanad_files/${old.fileId}`).get()).data()!;
    assert.equal(purgedFile.status, 'purged'); assert.equal(blobStore.contents.has(purgedFile.objectKey), false);
    assert.equal(await evidence(old.convId, 'sanad_consents'), consents);
    assert.equal(await evidence(old.convId, 'sanad_funnel_events'), events);
    assert.equal((await db.doc(`sanad_previews/${old.numberHash}`).get()).exists, true);
    const handoff = (await handoffs.docs[0].ref.get()).data()!;
    assert.equal(handoff.noteAr, ''); assert.equal(handoff.purgedAtMs, NOW); assert.equal(handoff.status, 'pending');
    assert.equal((await recent.ref.get()).data()?.subjectId, recent.subjectId);
    assert.equal((await db.doc(`sanad_files/${recent.fileId}`).get()).data()?.status, 'active');
    assert.deepEqual((await paid.ref.get()).data(), paidBefore, 'idle paid subscriber stays untouched');
    assert.equal((await db.doc(`sanad_files/${paid.fileId}`).get()).data()?.status, 'active');
    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), zeros);
    assert.deepEqual(await purgeConversation({ db, blobStore }, old.convId, 'retention', NOW),
      { files: 0, messages: 0, gatewayMessages: 0 });

    const erased = await build('erasure', 0);
    clock = NOW + 100;
    await send(erased.label, 'امسح بياناتي');
    const erasureId = `msg-${serial}`;
    const requestAt = clock;
    const rotated = (await erased.ref.get()).data()!;
    assert.notEqual(rotated.subjectId, erased.subjectId);
    assert.equal(rotated.purge.dueAtMs, requestAt);
    await send(erased.label, 'بدور على شغل');
    const fresh = await storeInboundFile(deps, { convId: erased.convId, subjectId: rotated.subjectId,
      bytes: tinyPdf(), mimeType: 'application/pdf' });
    await send(erased.label, '', fresh);
    const restarted = (await erased.ref.get()).data()!;
    const freshMessages = (await erased.ref.collection('messages').where('atMs', '>', requestAt).get()).size;
    assert.ok(freshMessages > 0);
    // Round 2 (N1): dedup markers survive an erasure purge, so a redelivered erasure is a duplicate.
    const markersBefore = (await erased.ref.collection('inbound').get()).docs.map(doc => doc.id).sort();
    assert.ok(markersBefore.includes(erasureId));
    assert.deepEqual(await runSanadPurge({ db, blobStore }, clock), { ...zeros, erasure: 1, files: 1 });
    assert.equal((await db.doc(`sanad_files/${erased.fileId}`).get()).data()?.status, 'purged');
    const freshFile = (await db.doc(`sanad_files/${fresh.file!.fileId}`).get()).data()!;
    assert.equal(freshFile.status, 'active'); assert.ok(blobStore.contents.has(freshFile.objectKey));
    assert.equal((await erased.ref.collection('messages').where('atMs', '<=', requestAt).get()).size, 0);
    assert.equal((await erased.ref.collection('messages').get()).size, freshMessages);
    assert.deepEqual((await erased.ref.collection('inbound').get()).docs.map(doc => doc.id).sort(), markersBefore);
    const replay = await runFunnelTurn({ ...deps, nowMs: clock + 1 }, req(erased.label, { kind: 'inbound', adLead: false,
      message: { id: erasureId, atMs: requestAt, kind: 'text', text: 'امسح بياناتي', file: null } }));
    assert.equal(replay.status, 'duplicate', 'a redelivered erasure never erases the fresh start');
    assert.equal((await db.doc(`sanad_files/${fresh.file!.fileId}`).get()).data()?.status, 'active');
    assert.equal((await erased.ref.get()).data()?.subjectId, rotated.subjectId);
    assert.deepEqual((await erased.ref.get()).data()?.state, restarted.state);
    assert.equal((await erased.ref.get()).data()?.subjectId, rotated.subjectId);
    assert.deepEqual(await runSanadPurge({ db, blobStore }, clock), zeros);

    const busy = await build('busy', 90);
    assert.equal((await acquireLease(db, busy.convId, 'inflight-turn', NOW)).ok, true);
    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), { ...zeros, skippedBusy: 1 });
    assert.equal((await busy.ref.get()).data()?.subjectId, busy.subjectId);
    assert.equal((await db.doc(`sanad_files/${busy.fileId}`).get()).data()?.status, 'active');
    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW, { deadlineMs: Date.now() - 1 }), zeros);
    await releaseLease(db, busy.convId, 'inflight-turn');
    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), { ...zeros, retention: 1, files: 1 });
    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), zeros);
    // F11: cursor past 150 older paid candidates to reach an unpaid conversation in the same run.
    {
      const lateId = 'pagination-unpaid';
      await ensureConversation(db, { convId: lateId, transport: 'sim', numberHash: 'pagination-unpaid-hash', nowMs: NOW - 100 * DAY });
      await conversationRef(db, lateId).update({ 'state.lastGenuineInboundMs': NOW - 100 * DAY });
      const batch = db.batch();
      for (let i = 0; i < 150; i++) {
        batch.set(conversationRef(db, `pagination-paid-${i}`), {
          ...paidBefore, state: { ...paidBefore.state, lastGenuineInboundMs: NOW - (151 + i) * DAY },
        });
        // D5: only a current subscription exempts a conversation from retention.
        batch.set(db.doc(`sanad_subscriptions/pagination-paid-${i}`), { status: 'active', endsAtMs: NOW + DAY, expiredAtMs: null });
      }
      await batch.commit();
      assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), { ...zeros, retention: 1 });
      assert.equal((await conversationRef(db, lateId).get()).data()?.purgeReason, 'retention');
      // Paid skips also do not spend an explicit eligible-document limit.
      const limited = db.batch();
      for (const id of ['limited-one', 'limited-two']) limited.set(conversationRef(db, id), {
        ...(await conversationRef(db, lateId).get()).data()!,
        state: { ...initialFunnelState({ nowMs: NOW - 100 * DAY }), lastGenuineInboundMs: NOW - 100 * DAY },
      });
      await limited.commit();
      assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW, { limit: 1 }), { ...zeros, retention: 1 });
      assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW, { limit: 1 }), { ...zeros, retention: 1 });
      assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), zeros);
      // The default eligible limit drains a 201-document backlog across multiple query pages.
      const backlog = db.batch();
      const template = (await conversationRef(db, lateId).get()).data()!;
      for (let i = 0; i < 201; i++) backlog.set(conversationRef(db, `backlog-${i}`), {
        ...template, state: { ...initialFunnelState({ nowMs: NOW - 100 * DAY }), lastGenuineInboundMs: NOW - 100 * DAY },
      });
      await backlog.commit();
      assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), { ...zeros, retention: 201 });
    }
    // Gateway fixtures use real message ids so the real save paths exercise tombstone deduplication.
    async function gatewayFixture(label: string, atMs: number, count = 3, publicLatest = false) {
      const convId = `gateway-purge-${label}`, session = `purge-${label}-${randomUUID().slice(0, 8)}`;
      const phone = '201000000001', gatewayId = buildGatewayConversationId(session, phone);
      const ref = conversationRef(db, convId), gatewayRef = db.collection('gateway_conversations').doc(gatewayId);
      await ensureConversation(db, { convId, transport: 'gateway', numberHash: `hash-${label}`, nowMs: atMs,
        gateway: { conversationId: gatewayId, session } });
      await ref.update({ 'state.lastGenuineInboundMs': atMs });
      const ownership = { owner: 'sanad', reason: 'new_after_go_live', decidedBy: 'system', sinceMs: atMs,
        seq: 1, protected: true, convId };
      await gatewayRef.set({ id: gatewayId, sanad: ownership, lastMessage: 'private preview',
        lastMessageAt: Timestamp.fromMillis(atMs + count - 2) });
      const batch = db.batch(), messages = [];
      for (let i = 0; i < count; i++) {
        const providerMessageId = `false_${phone}@c.us_${label}-${i}`;
        const id = gatewayDedupKey(session, providerMessageId), messageRef = db.collection('gateway_messages').doc(id);
        const data = { id, conversationId: gatewayId, direction: i % 2 ? 'outbound' : 'inbound',
          type: i === 0 ? 'document' : 'text', timestamp: Timestamp.fromMillis(atMs + i - 1), privacy: 'sanad',
          providerMessageId, dedupKey: id, content: i === 0 ? { caption: 'private CV', fileName: 'private.pdf',
            mediaUrl: 'http://127.0.0.1/private' } : { text: 'private text' },
          metadata: { profileName: 'private name', unrelated: 'keep' }, sanadFileId: 'private-file' };
        batch.set(messageRef, data); messages.push({ ref: messageRef, data });
      }
      const publicRef = db.collection('gateway_messages').doc(`${convId}-public`);
      const publicData = { conversationId: gatewayId, direction: 'outbound', type: 'text', content: { text: 'sales reply' },
        timestamp: Timestamp.fromMillis(publicLatest ? atMs + count : atMs - 2), metadata: { profileName: 'sales name' } };
      batch.set(publicRef, publicData);
      if (publicLatest) batch.update(gatewayRef, { lastMessage: 'sales reply', lastMessageAt: publicData.timestamp });
      const outbox = [], acks = [];
      for (let i = 0; i < 3; i++) {
        const entry = db.collection('sanad_outbox').doc(`${convId}-entry-${i}`);
        const ack = db.collection('sanad_outbox_acks').doc(`${convId}-ack-${i}`);
        batch.set(entry, { convId, createdAtMs: atMs + i - 1, text: 'private reply', status: 'sent' });
        batch.set(ack, { entryId: entry.id, providerMessageId: `reply-${i}`, session });
        outbox.push(entry); acks.push(ack);
      }
      // Multiple index rows for the same entry must all go away.
      const extraAck = db.collection('sanad_outbox_acks').doc(`${convId}-extra-ack`);
      batch.set(extraAck, { entryId: outbox[0].id, session });
      const work = [];
      for (const [i, status] of ['done', 'skipped', 'done', 'pending'].entries()) {
        const item = db.collection('sanad_gateway_work').doc(`${convId}-work-${i}`);
        batch.set(item, { gatewayConversationId: gatewayId, status, atMs: i === 3 ? atMs - 1 : atMs + i - 1 });
        work.push(item);
      }
      const notes = [];
      for (let i = 0; i < count; i++) {
        const note = gatewayRef.collection('notes').doc(`sanad_${String(i).padStart(4, '0')}`);
        batch.set(note, { text: 'private profile and preview', createdAt: Timestamp.fromMillis(atMs + i) });
        notes.push(note);
      }
      const humanNote = gatewayRef.collection('notes').doc('human_note');
      const humanNoteData = { text: 'sales note', createdAt: Timestamp.fromMillis(atMs) };
      batch.set(humanNote, humanNoteData);
      await batch.commit();
      return { convId, ref, gatewayRef, ownership, messages, publicRef, publicData, outbox, acks, extraAck, work,
        notes, humanNote, humanNoteData,
        envelope: { id: randomUUID(), timestamp: atMs, event: 'message', session, metadata: { brandId: 'test', label: 'test' },
          payload: { id: messages[0].data.providerMessageId, timestamp: (atMs - 1) / 1000, from: `${phone}@c.us`,
            to: '201999999999@c.us', type: 'document', body: 'private CV', hasMedia: true,
            media: { mimetype: 'application/pdf', filename: 'private.pdf' } } } as WahaWebhookEnvelope<WahaMessagePayload> };
    }
    async function assertTombstone(message: Awaited<ReturnType<typeof gatewayFixture>>['messages'][number], reason: string) {
      const data = (await message.ref.get()).data()!;
      assert.deepEqual(data.content, { purged: true });
      assert.ok(data.purgedAt instanceof Timestamp); assert.equal(data.purgeReason, reason);
      for (const field of ['id', 'direction', 'type', 'timestamp', 'conversationId', 'privacy', 'providerMessageId', 'dedupKey'] as const)
        assert.deepEqual(data[field], message.data[field], `tombstone preserves ${field}`);
      assert.equal('sanadFileId' in data, false);
      assert.deepEqual(data.metadata, { unrelated: 'keep' });
    }
    async function assertNoteTombstones(fixture: Awaited<ReturnType<typeof gatewayFixture>>, reason: string, cutoffMs?: number) {
      for (const note of fixture.notes) {
        const data = (await note.get()).data()!;
        // An erasure covers only notes written up to its request; a fresh start's newer note keeps its text.
        if (cutoffMs !== undefined && data.createdAt.toMillis() > cutoffMs) {
          assert.equal(data.text, 'private profile and preview'); assert.equal(data.purgedAt, undefined); continue;
        }
        assert.equal(data.text, ''); assert.equal(data.purgeReason, reason);
        assert.ok(data.purgedAt instanceof Timestamp); assert.ok(data.createdAt instanceof Timestamp);
      }
      assert.deepEqual((await fixture.humanNote.get()).data(), fixture.humanNoteData);
    }
    const gatewayOld = await gatewayFixture('retention', NOW - 90 * DAY, 203);
    const gatewayPaid = await gatewayFixture('paid', NOW - 120 * DAY);
    await gatewayPaid.ref.update({ 'state.paid': paidBefore.state.paid });
    await db.doc(`sanad_subscriptions/${gatewayPaid.convId}`).set({ status: 'active', endsAtMs: NOW + DAY, expiredAtMs: null });
    const gatewayPaidBefore = (await gatewayPaid.ref.get()).data();
    // The same fenced lease protects gateway data as simulator data.
    await gatewayOld.ref.update({ 'state.erasureRequestedAtMs': NOW - 100 * DAY, 'state.freshStartAtMs': NOW - 99 * DAY });
    await acquireLease(db, gatewayOld.convId, 'gateway-inflight', NOW);
    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), { ...zeros, skippedBusy: 1 });
    assert.deepEqual((await gatewayOld.messages[0].ref.get()).data(), gatewayOld.messages[0].data);
    await releaseLease(db, gatewayOld.convId, 'gateway-inflight');
    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), { ...zeros, retention: 1, gatewayMessages: 203 });
    const retained = (await gatewayOld.ref.get()).data()!.state;
    assert.equal(retained.erasureRequestedAtMs, NOW - 100 * DAY);
    assert.equal(retained.freshStartAtMs, NOW - 99 * DAY);
    for (const message of gatewayOld.messages) await assertTombstone(message, 'retention');
    await assertNoteTombstones(gatewayOld, 'retention');
    assert.deepEqual((await gatewayOld.publicRef.get()).data(), gatewayOld.publicData);
    assert.equal((await gatewayOld.gatewayRef.get()).data()?.lastMessage, '[محتوى سند اتمسح]');
    assert.deepEqual((await gatewayOld.gatewayRef.get()).data()?.sanad, gatewayOld.ownership);
    for (const ref of [...gatewayOld.outbox, ...gatewayOld.acks, gatewayOld.extraAck, ...gatewayOld.work.slice(0, 3)])
      assert.equal((await ref.get()).exists, false);
    assert.equal((await gatewayOld.work[3].get()).data()?.status, 'pending');
    assert.deepEqual((await gatewayPaid.ref.get()).data(), gatewayPaidBefore);
    for (const message of gatewayPaid.messages) assert.deepEqual((await message.ref.get()).data(), message.data);
    for (const note of gatewayPaid.notes) assert.equal((await note.get()).data()!.text, 'private profile and preview');
    for (const ref of [...gatewayPaid.outbox, ...gatewayPaid.acks, ...gatewayPaid.work]) assert.equal((await ref.get()).exists, true);

    assert.equal(await saveHistoricalGatewayMessage(gatewayOld.envelope), 'duplicate');
    const redelivered = await saveGatewayInboundMessage(gatewayOld.envelope, {
      sanadGate: async () => ({ routing: 'off', goLiveAtMs: null }),
    });
    assert.ok(redelivered.saved && redelivered.duplicate);
    await assertTombstone(gatewayOld.messages[0], 'retention');
    // Repeating retention preserves tombstones, including their timestamp and Firestore update time.
    const tombstones = await db.getAll(...gatewayOld.messages.map(message => message.ref));
    await gatewayOld.ref.update({ 'state.lastGenuineInboundMs': NOW - 90 * DAY });
    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), { ...zeros, retention: 1 });
    const repeated = await db.getAll(...gatewayOld.messages.map(message => message.ref));
    for (let i = 0; i < tombstones.length; i++) {
      assert.deepEqual(repeated[i].data(), tombstones[i].data(), 'repeat purge preserves the original tombstone');
      assert(repeated[i].updateTime!.isEqual(tombstones[i].updateTime!), 'repeat purge performs no message update');
    }
    await assertNoteTombstones(gatewayOld, 'retention');

    const gatewayErased = await gatewayFixture('erasure', NOW - 10_000, 203);
    const requestMs = NOW - 10_000;
    await gatewayErased.ref.update({ revokedSubjects: ['revoked-gateway-subject'],
      purge: { dueAtMs: requestMs, reason: 'erasure' }, 'state.erasureRequestedAtMs': requestMs });
    assert.deepEqual(await runSanadPurge({ db, blobStore }, NOW), { ...zeros, erasure: 1, gatewayMessages: 2 });
    await assertNoteTombstones(gatewayErased, 'erasure', requestMs);
    assert.equal((await gatewayErased.notes[0].get()).data()!.text, '', 'the note at the request time is covered');
    assert.equal((await gatewayErased.notes[1].get()).data()!.text, 'private profile and preview', 'a newer note is kept');
    for (const message of gatewayErased.messages.slice(0, 2)) await assertTombstone(message, 'erasure');
    for (const message of gatewayErased.messages.slice(2)) assert.deepEqual((await message.ref.get()).data(), message.data);
    for (const ref of [...gatewayErased.outbox.slice(0, 2), ...gatewayErased.acks.slice(0, 2), gatewayErased.extraAck,
      ...gatewayErased.work.slice(0, 2)]) assert.equal((await ref.get()).exists, false);
    for (const ref of [gatewayErased.outbox[2], gatewayErased.acks[2], ...gatewayErased.work.slice(2)])
      assert.equal((await ref.get()).exists, true);
    assert.equal((await gatewayErased.gatewayRef.get()).data()?.lastMessage, 'private preview');
    assert.deepEqual((await gatewayErased.publicRef.get()).data(), gatewayErased.publicData);
    assert.deepEqual((await gatewayErased.gatewayRef.get()).data()?.sanad, gatewayErased.ownership);
    assert.equal(await saveHistoricalGatewayMessage(gatewayErased.envelope), 'duplicate');
    await assertTombstone(gatewayErased.messages[0], 'erasure');
    // A public latest message keeps its preview even when older private messages are tombstoned.
    const publicLatest = await gatewayFixture('public-latest', NOW - 90 * DAY, 3, true);
    assert.deepEqual(await purgeConversation({ db, blobStore }, publicLatest.convId, 'retention', NOW),
      { files: 0, messages: 0, gatewayMessages: 3 });
    assert.equal((await publicLatest.gatewayRef.get()).data()?.lastMessage, 'sales reply');
    assert.deepEqual((await publicLatest.publicRef.get()).data(), publicLatest.publicData);
    // F8: both build paths replace only a retired subject's master, before its pending purge.
    for (const mode of ['draft', 'legacy'] as const) {
      const retired = await build(`fresh-master-${mode}`, 0);
      const oldMaster = masterFromRaw(MASTER_CV_FIXTURES[0].golden,
        { kinds: ['text'], textLayer: true, promptVersion: 'test' }, MASTER_CV_FIXTURES[0].text, true);
      assert(oldMaster.ok);
      await db.doc(`sanad_cv_masters/${retired.convId}`).set({ convId: retired.convId, subjectId: retired.subjectId,
        current: oldMaster.master, status: 'approved', interviewDraft: true, sourceInboundId: 'retired-inbound',
        answers: { expected_salary: { text: 'retired salary', atMs: clock, inboundId: 'retired-answer' } },
        translations: { ar: { retired: true } }, approval: { hash: oldMaster.master.hash, version: 1, atMs: clock, inboundId: 'retired-approval' },
        pdf: { fileId: retired.fileId, masterHash: oldMaster.master.hash }, cleanupFileIds: ['retired-cleanup'],
        history: [{ version: 99, hash: 'retired-hash', atMs: clock, origin: 'customer_edit' }], createdAtMs: 1, updatedAtMs: 1 });
      await send(retired.label, 'امسح بياناتي');
      const erasedAt = clock, rotated = (await retired.ref.get()).data()!;
      // build() ends with «اشترك», a human handoff; Sanad answers the fresh start only once staff return it.
      await turn(retired.label, { kind: 'returned_to_sanad', by: 'staff', atMs: ++clock });
      await send(retired.label, 'بدور على شغل');
      const consented = await send(retired.label, 'موافق');
      assert(consented.state.freshStartAtMs! > erasedAt);
      const services = masterServices({ db, convId: retired.convId, subjectId: rotated.subjectId, nowMs: ++clock,
        numberHash: rotated.numberHash, env: deps.env!, blobStore, moderatorActive: async () => true,
        renderMaster: async () => ({ pdf: tinyPdf(), pages: 1 }),
        gate: async () => ({ ok: true, pages: 1 } as Awaited<ReturnType<typeof import('../sanad/cv/pdf-gate').checkCvPdf>>) },
        () => ({ providers: [fakeProvider(MASTER_CV_FIXTURES[0].golden)], readFile: async () => null }));
      const opts = { dataClass: 'customer' as const, source: [textPart(MASTER_CV_FIXTURES[0].text)] };
      const result = mode === 'draft' ? await services.buildMasterDraft!(opts) : await services.buildMaster({ ...opts, pool: 'paid' });
      assert(result.ok);
      const freshMaster = await readMaster(db, retired.convId); assert(freshMaster);
      assert.equal(freshMaster.subjectId, rotated.subjectId); assert.equal(freshMaster.current.version, 1);
      assert.equal(freshMaster.history.length, 1); assert.equal(freshMaster.history[0].origin, 'extracted');
      assert.deepEqual(freshMaster.answers, {}); assert.deepEqual(freshMaster.cleanupFileIds, []);
      assert.equal(freshMaster.translations, undefined); assert.equal(freshMaster.approval, null); assert.equal(freshMaster.sourceInboundId, null);
      assert.notEqual(freshMaster.pdf?.fileId, retired.fileId); assert(freshMaster.createdAtMs > erasedAt);
      assert.equal(freshMaster.interviewDraft, mode === 'draft' ? true : undefined);
      assert.equal((await db.doc(`sanad_files/${retired.fileId}`).get()).data()?.status, 'revoked');
      const purged = await purgeConversation({ db, blobStore }, retired.convId, 'erasure', ++clock);
      assert.equal(purged.files, 1); assert.equal((await db.doc(`sanad_files/${retired.fileId}`).get()).data()?.status, 'purged');
      assert.deepEqual(await readMaster(db, retired.convId), freshMaster, 'old purge preserves every field of the fresh master');
      if (freshMaster.pdf) assert.equal((await db.doc(`sanad_files/${freshMaster.pdf.fileId}`).get()).data()?.status, 'active');
      const mismatch = await saveMasterVersion(db, retired.convId, 'unrelated-subject', oldMaster.master,
        { expectedVersion: null, nowMs: ++clock, origin: 'extracted' });
      assert.deepEqual(mismatch, { ok: false, error: 'subject_mismatch' });
      assert.deepEqual(await readMaster(db, retired.convId), freshMaster);
    }
    sanadLog.info('test', 'Passed simulator and gateway retention, erasure isolation, tombstone dedup, leases and repeat runs');
  } finally {
    for (const collection of await db.listCollections()) await db.recursiveDelete(collection);
    await deleteApp(app);
  }
}
main().catch(error => { sanadLog.error('test', 'Funnel purge emulator suite failed', error); process.exitCode = 1; });
