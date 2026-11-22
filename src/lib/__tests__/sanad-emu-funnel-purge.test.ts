import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { fakeProvider } from '../sanad/llm/fake';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { runFunnelTurn, storeInboundFile, type FunnelTurnDeps } from '../sanad/funnel/runner';
import { conversationRef, acquireLease, releaseLease, ensureConversation } from '../sanad/funnel/store';
import { runSanadPurge, purgeConversation, RETENTION_DAYS } from '../sanad/funnel/purge';
import { initialFunnelState } from '../sanad/funnel/engine';
import type { CvExtractionRaw } from '../sanad/funnel/extract';
import type { FunnelInput, InboundMessage } from '../sanad/funnel/types';
import { sanadLog } from '../sanad/redact';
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
  const app = initializeApp({ projectId }, projectId), db = getFirestore(app);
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
  const zeros = { retention: 0, erasure: 0, files: 0, skippedBusy: 0, errors: 0 };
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
    const paidBefore = (await paid.ref.get()).data()!;
    assert.ok(paidBefore.state.lastGenuineInboundMs < NOW - 120 * DAY);

    // An activation input does not move the genuine inbound clock. Stopped conversations reject it;
    // successful activations become paid and are explicitly exempt from this phase's retention.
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
    assert.deepEqual(await purgeConversation({ db, blobStore }, old.convId, 'retention', NOW), { files: 0, messages: 0 });

    const erased = await build('erasure', 0);
    clock = NOW + 100;
    await send(erased.label, 'امسح بياناتي');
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
    // G7: delete old dedup ids (including phone-bearing ids) through the request time, across batches.
    for (let offset = 0; offset < 405; offset += 400) {
      const markers = db.batch();
      for (let i = offset; i < Math.min(405, offset + 400); i++) {
        markers.set(erased.ref.collection('inbound').doc(`201000000000:old-${i}`), { atMs: requestAt - 1 });
      }
      await markers.commit();
    }
    await erased.ref.collection('inbound').doc('201000000000:at-erasure').set({ atMs: requestAt });
    await erased.ref.collection('inbound').doc('201000000000:fresh').set({ atMs: requestAt + 1 });
    const freshMarkers = (await erased.ref.collection('inbound').where('atMs', '>', requestAt).get()).docs.map(doc => doc.id).sort();
    assert.deepEqual(await runSanadPurge({ db, blobStore }, clock), { ...zeros, erasure: 1, files: 1 });
    assert.equal((await db.doc(`sanad_files/${erased.fileId}`).get()).data()?.status, 'purged');
    const freshFile = (await db.doc(`sanad_files/${fresh.file!.fileId}`).get()).data()!;
    assert.equal(freshFile.status, 'active'); assert.ok(blobStore.contents.has(freshFile.objectKey));
    assert.equal((await erased.ref.collection('messages').where('atMs', '<=', requestAt).get()).size, 0);
    assert.equal((await erased.ref.collection('messages').get()).size, freshMessages);
    assert.equal((await erased.ref.collection('inbound').where('atMs', '<=', requestAt).get()).size, 0);
    assert.deepEqual((await erased.ref.collection('inbound').get()).docs.map(doc => doc.id).sort(), freshMarkers);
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
      for (let i = 0; i < 150; i++) batch.set(conversationRef(db, `pagination-paid-${i}`), {
        ...paidBefore, state: { ...paidBefore.state, lastGenuineInboundMs: NOW - (151 + i) * DAY },
      });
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
    sanadLog.info('test', 'Passed emulator retention, erasure isolation, evidence retention, leases and repeat runs');
  } finally {
    for (const collection of await db.listCollections()) await db.recursiveDelete(collection);
    await deleteApp(app);
  }
}
main().catch(() => { sanadLog.error('test', 'Funnel purge emulator suite failed'); process.exitCode = 1; });
