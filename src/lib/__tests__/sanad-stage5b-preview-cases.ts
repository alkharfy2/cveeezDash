import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { fakeProvider } from '../sanad/llm/fake';
import { SYNTHETIC_CVS } from '../sanad/funnel/fixtures';
import { buildFunnelServices } from '../sanad/funnel/services';
import { initialFunnelState } from '../sanad/funnel/engine';
import { commitTurn, renewLease, StaleFunnelLease } from '../sanad/funnel/store';
import { previewAvailability, previewDeliveryFailed, recordPreviewDelivery } from '../sanad/funnel/preview-claim';
import { memoryBlobStore } from '../sanad/storage/blob-store';

/** The same transaction regressions run in memory and against the existing emulator suite. */
export async function previewAccountingCases(db: Firestore) {
  const convId = 'synthetic_conversation', numberHash = 'synthetic_number_hash';
  const ref = db.doc(`sanad_conversations/${convId}`), claimRef = db.doc(`sanad_previews/${numberHash}`);
  const state = initialFunnelState({ nowMs: 1 });
  await ref.set({ transport: 'gateway', numberHash, subjectId: 'synthetic_subject', revokedSubjects: [], state,
    seq: 0, lease: { owner: 'first', untilMs: 600000 }, createdAtMs: 1, updatedAtMs: 1 });
  await db.doc('gateway_conversations/synthetic_gateway').set({ sanad: { owner: 'sanad', seq: 1 } });
  const provider = fakeProvider({ isCv: true, track: 'accounting', roleIds: ['acc_cost'], years: 5, cityText: 'مدينة نصر',
    gender: null, militaryStatus: null, nationality: null, certificates: [], skills: ['sap', 'excel'], currentEmployer: null,
    summaryAr: 'محاسب تكاليف تجريبي', facts: [] });
  const services = (owner: string, turnId = 'synthetic_inbound') => buildFunnelServices({ db, env: { NODE_ENV: 'test' },
    nowMs: 10, convId, numberHash, subjectId: 'synthetic_subject', turnId, turnLeaseOwner: owner,
    llm: { providersFor: () => [provider], transcribersFor: () => [] },
    blobStore: memoryBlobStore(), moderatorActive: async () => true, search: null });
  const first = services('first');
  assert.deepEqual(await first.claimExtraction({ replacement: false }), { ok: true });
  const extraction = await first.extractCv([{ kind: 'text', fileId: null, mimeType: null, text: SYNTHETIC_CVS[0].text,
    bytes: 0, pages: null, inboundId: 'synthetic_inbound', atMs: 10 }], { pool: 'free', dataClass: 'public' });
  assert(extraction.ok); assert.equal(provider.calls.length, 1);
  // Extraction succeeded, then the turn lost its lease before publication.
  await ref.update({ lease: { owner: 'second', untilMs: 600000 } });
  const replies = [{ kind: 'text' as const, text: 'Synthetic preview', preview: { status: 'shown' as const, vacancyIds: ['synthetic_vacancy'] } }];
  const commit = (owner: string, transport: 'gateway' | 'sim' = 'gateway') => commitTurn(db, { convId, owner, nowMs: 20,
    state: { ...state, stage: 'paywall', preview: { status: 'shown', vacancyIds: ['synthetic_vacancy'], atMs: 20 } },
    transcript: [], inboundId: 'synthetic_inbound', consents: [], events: [], handoff: null, rotateSubject: false, replies,
    ...(transport === 'gateway' ? { gateway: { gatewayConversationId: 'synthetic_gateway', session: 'synthetic_session',
      workId: null, messageDocId: null, storedFileId: null } } : {}) });
  await assert.rejects(commit('first'), StaleFunnelLease);
  assert.equal((await claimRef.get()).data()?.status, 'claimed');
  assert.equal((await db.doc(`sanad_outbox/${convId}_synthetic_inbound_0`).get()).exists, false);
  const replay = services('second');
  assert.deepEqual(await replay.claimExtraction({ replacement: false }), { ok: true });
  assert.equal((await claimRef.get()).data()?.attempts, 1, 'same inbound replay never spends another attempt');
  assert.deepEqual(await replay.claimExtraction({ replacement: false }), { ok: true });
  await replay.releaseExtraction({ replacement: false });
  await replay.releaseExtraction({ replacement: false });
  // Both reservations belong to this service replay; neither release may later refund another turn.
  assert.equal((await claimRef.get()).data()?.attempts, 0);
  assert.deepEqual(await services('second', 'synthetic_next_inbound').claimExtraction({ replacement: false }), { ok: true });
  await replay.releaseExtraction({ replacement: false });
  assert.equal((await claimRef.get()).data()?.attempts, 1, 'repeated releases cannot refund an unrelated claim');
  await assert.rejects(first.claimExtraction({ replacement: false }), /Stale/);
  await assert.rejects(first.releaseExtraction({ replacement: false }), /Stale/);
  assert.equal(await renewLease(db, convId, 'first', 50), false);
  assert.equal(await renewLease(db, convId, 'second', 50), true);
  assert.equal((await ref.get()).data()?.lease.untilMs, 600050);
  await replay.markPreviewUsed({ status: 'shown', vacancyIds: ['synthetic_vacancy'] });
  assert.equal((await claimRef.get()).data()?.status, 'claimed', 'engine service cannot consume before commit');
  await commit('second');
  const entryId = `${convId}_synthetic_inbound_0`, outboxRef = db.doc(`sanad_outbox/${entryId}`);
  const entry = (await outboxRef.get()).data()!;
  assert.equal((await claimRef.get()).data()?.status, 'claimed', 'queueing is not delivery');
  assert.equal(await previewDeliveryFailed(db, { convId, numberHash }), false);
  for (const status of ['cancelled', 'failed', 'denied', 'needs_review', 'sending', 'sent']) {
    await outboxRef.update({ status });
    assert.equal(await previewDeliveryFailed(db, { convId, numberHash }), ['cancelled', 'failed', 'denied'].includes(status));
    assert.equal(await previewAvailability(db, { convId, numberHash }), 'mine');
  }
  await db.runTransaction(tx => recordPreviewDelivery(db, tx, 'superseded', { convId, preview: entry.preview }, 30));
  assert.equal((await claimRef.get()).data()?.status, 'claimed', 'superseded delivery is fenced');
  await db.runTransaction(tx => recordPreviewDelivery(db, tx, entryId, { convId, preview: entry.preview }, 40));
  assert.equal((await claimRef.get()).data()?.shownAtMs, 40);
  assert.equal(await previewAvailability(db, { convId, numberHash }), 'used');
  await db.runTransaction(tx => recordPreviewDelivery(db, tx, entryId, { convId, preview: entry.preview }, 50));
  assert.equal((await claimRef.get()).data()?.shownAtMs, 40, 'delivery is idempotent');
  // Legacy shown claims remain consumed; there is no reliable proof to refund historical sends.
  await claimRef.set({ convId, status: 'shown', attempts: 2, replacements: 0 });
  assert.equal(await previewAvailability(db, { convId, numberHash }), 'used');
  // Simulator consumption commits together with the reply, without a network acknowledgement.
  await claimRef.set({ convId, status: 'claimed', attempts: 1, replacements: 0 });
  await ref.update({ transport: 'sim', lease: { owner: 'sim', untilMs: 1000 } });
  await commit('sim', 'sim');
  assert.equal((await claimRef.get()).data()?.status, 'shown');
  await ref.update({ lease: { owner: 'expired', untilMs: 20 } });
  assert.equal(await renewLease(db, convId, 'expired', 21), false);
  await assert.rejects(commit('expired', 'sim'), StaleFunnelLease, 'an expired owner cannot publish without takeover');
}
