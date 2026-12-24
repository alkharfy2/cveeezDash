import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { FieldPath, getFirestore, Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { gatewayErasureActive } from '../sanad/gateway/ownership';
import { erasureActive } from '../sanad/funnel/erasure';
import { dispatchSanadOutbox } from '../sanad/gateway/dispatch';
import { runSanadPurge } from '../sanad/funnel/purge';
import { SANAD_DATA_INVENTORY } from '../sanad/safety/data-inventory';
import { dailyFixture } from './sanad-daily-fixtures';

// Each entry drives both a nonempty fixture assertion and a post-erasure deletion assertion below.
const erasureCoverage: Record<string, 'convId' | 'subjectId' | 'ownerId' | 'entryId' | 'gatewayConversationId' | 'documentId'> = {
  sanad_cv_masters: 'subjectId', sanad_tailored: 'subjectId', sanad_forwards: 'convId', sanad_digests: 'subjectId',
  sanad_summaries: 'convId', sanad_digest_builds: 'convId', sanad_bounce_reports: 'convId', sanad_master_reminders: 'convId', sanad_master_reminder_versions: 'convId', sanad_digest_delay_notices: 'convId', sanad_status_links: 'subjectId',
  sanad_status_link_heads: 'documentId', sanad_outbox: 'convId', sanad_outbox_acks: 'entryId',
  sanad_gateway_work: 'gatewayConversationId', sanad_waitlist: 'convId', sanad_oauth_retired: 'ownerId',
};

/**
 * K4 acceptance: one customer with rows in every customer-data collection → «امسح بياناتي» → the daily purge.
 * Afterwards only the documented proofs and records remain, and they carry no customer content.
 */
async function main() {
  assert.deepEqual(Object.keys(erasureCoverage).sort(), Object.entries(SANAD_DATA_INVENTORY)
    .filter(([, entry]) => entry.rule === 'erased').map(([collection]) => collection).sort(),
    'every erased inventory collection must have an exercised erasure fixture');
  console.log('✓ every erased inventory collection has erasure fixture coverage');
  assert.match(readFileSync('deploy/vps/waha-media-prune.sh', 'utf8'), /^MAX_AGE_MIN=4320$/m);
  assert.match(readFileSync('docs/sanad/DATA_INVENTORY.md', 'utf8'), /files older than \*\*72 h\*\*/);
  console.log('✓ media prune keeps a 72-hour margin for the retry backlog');
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped erasure emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  const projectId = `demo-erasure-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try {
    const db = getFirestore(app), f = await dailyFixture(db);
    const x = await f.offer(), other = await f.offer();
    const before = f.evening - 60_000, CONTENT = 'سيرتي الذاتية: مهندس مدني في شركة كذا 01001234567';
    const seed: [string, Record<string, unknown>][] = [
      [`sanad_cv_masters/${x.convId}`, { convId: x.convId, subjectId: x.subjectId, current: { clauses: [{ id: 'c1', text: CONTENT }] } }],
      [`sanad_forwards/fw_${x.convId}`, { convId: x.convId, subjectId: x.subjectId, atMs: before, text: CONTENT }],
      [`sanad_bounce_reports/br_${x.convId}`, { convId: x.convId, subjectId: x.subjectId, atMs: before }],
      [`sanad_status_links/link_${x.convId}`, { convId: x.convId, subjectId: x.subjectId }],
      [`sanad_summaries/${x.convId}_2026-11-20`, { convId: x.convId, subjectId: x.subjectId, status: 'built' }],
      [`sanad_digest_builds/b_${x.convId}`, { convId: x.convId, subjectId: x.subjectId }],
    [`sanad_master_reminders/${x.convId}_2026-11-23`, { convId: x.convId, subjectId: x.subjectId, ymd: '2026-11-23' }],
    [`sanad_master_reminder_versions/${x.convId}_${'a'.repeat(64)}`, { convId: x.convId, subjectId: x.subjectId, count: 1 }],
      [`sanad_digest_delay_notices/d_${x.convId}`, { convId: x.convId, subjectId: x.subjectId, digestId: `d_${x.convId}`, createdAtMs: before }],
      [`sanad_outbox/out_${x.convId}`, { convId: x.convId, gatewayConversationId: x.gatewayId, createdAtMs: before, text: CONTENT, status: 'sent' }],
      [`sanad_outbox_acks/ack_${x.convId}`, { entryId: `out_${x.convId}`, session: 's', level: 3 }],
      [`sanad_oauth_retired/retired_${x.convId}`, { ownerId: x.convId, sealed: { kek: 'fake', data: 'ciphertext' }, subHash: 'retired-h', atMs: before }],
      [`sanad_gateway_work/w_${x.convId}`, { gatewayConversationId: x.gatewayId, status: 'done', atMs: before }],
      [`sanad_waitlist/${x.convId}`, { convId: x.convId, track: 'engineering', gatewayConversationId: x.gatewayId, atMs: before, status: 'waiting' }],
      [`sanad_handoffs/h_${x.convId}`, { convId: x.convId, noteAr: CONTENT, findingAr: CONTENT, receipt: { verdict: 'receipt', payerName: CONTENT }, atMs: before }],
      [`sanad_oauth_tokens/${x.convId}`, { ownerId: x.convId, kind: 'customer', subjectId: x.subjectId, status: 'active', email: 'customer@gmail.test',
        emailHash: 'h', subHash: 'h', scopes: ['gmail.send'], sealed: { kek: 'fake', data: 'ciphertext' }, generation: 1, connectedAtMs: before,
        updatedAtMs: before, endedAtMs: null, reason: null,
        healthDay: { ymd: f.ymd, checkedGeneration: 1, disconnected: false },
        reconnectNotice: { generation: 1, summaryId: null, digestId: `${x.convId}_${f.ymd}` } }],
      [`gateway_messages/m_${x.convId}`, { conversationId: x.gatewayId, privacy: 'sanad', content: { text: CONTENT }, timestamp: Timestamp.fromMillis(before) }],
      [`sanad_consents/${x.convId}_processing_in1`, { convId: x.convId, kind: 'processing', version: 'v1', atMs: before, inboundId: 'in1', reply: '1' }],
      [`sanad_alerts/daily_noack_${x.convId}_${f.ymd}`, { kind: 'daily_noack', convId: x.convId, ymd: f.ymd, at: before }],
      [`sanad_alerts/daily_stalled_${x.convId}_${f.ymd}`, { kind: 'daily_stalled', convId: x.convId, ymd: f.ymd,
        reason: 'awaiting_translation', atMs: before, sent: true }],
      [`sanad_alerts/daily_alloc_pending_${f.ymd}`, { kind: 'daily_alloc_pending', ymd: f.ymd,
        reason: 'allocation_pending', atMs: before, sent: false }],
      [`sanad_alloc_runs/${f.ymd}`, { state: 'complete', summary: { refusedByCustomer: {
        [x.convId]: { no_matching_jobs: 2, vacancy_cap: 1 } } } }],
    ];
    for (const [path, data] of seed) await db.doc(path).set(data);
    await db.doc(`sanad_status_link_heads/${x.convId}`).set({ linkId: 'L'.repeat(43) });
    await db.doc(`sanad_status_links/${'L'.repeat(43)}`).set({ convId: x.convId, subjectId: x.subjectId });
    await db.doc(`sanad_forwards/fw_${other.convId}`).set({ convId: other.convId, subjectId: other.subjectId, atMs: before, text: 'other' });
    const erasureQueries = Object.entries(erasureCoverage).map(([collection, key]) => {
      const value = key === 'subjectId' ? x.subjectId : key === 'entryId' ? `out_${x.convId}`
        : key === 'gatewayConversationId' ? x.gatewayId : x.convId;
      return { collection, query: db.collection(collection).where(key === 'documentId' ? FieldPath.documentId() : key, '==', value) };
    });
    for (const { collection, query } of erasureQueries)
      assert((await query.get()).size > 0, `${collection} needs a nonempty erasure fixture`);

    // The request: access ends at once.
    const requestAt = f.evening;
    assert.equal((await f.send(x, 'امسح بياناتي', requestAt)).status, 'ok');
    const conv = (await db.doc(`sanad_conversations/${x.convId}`).get()).data()!;
    assert.equal(conv.state.stage, 'erased'); assert.equal(conv.state.profile, null); assert.equal(conv.state.master, null);
    assert.notEqual(conv.subjectId, x.subjectId, 'subject rotated');
    assert.equal((await db.doc(`sanad_file_subjects/${x.subjectId}`).get()).data()?.revoked, true, 'every file link dies at once');
    const token = (await db.doc(`sanad_oauth_tokens/${x.convId}`).get()).data()!;
    assert.equal(token.status, 'revoked'); assert.equal(token.sealed, null); assert.equal(token.email, null, 'Gmail ends at the request (#71)');
    assert.deepEqual(token.healthDay, { ymd: f.ymd, checkedGeneration: 1, disconnected: false }, 'retained health proof has no content');
    assert.equal(token.reconnectPending, false, 'erasure cannot enter the reconnect notice pass');

    // The next daily purge run.
    const summary = await runSanadPurge({ db, blobStore: f.blobStore }, requestAt + 86_400_000);
    assert.equal(summary.erasure, 1); assert.equal(summary.errors, 0);
    for (const { collection, query } of erasureQueries) {
      const rows = await query.get();
      assert.equal(rows.size, 0, `${collection} still has the erased customer's rows`);
    }
    for (const path of [`sanad_outbox/out_${x.convId}`, `sanad_outbox_acks/ack_${x.convId}`, `sanad_gateway_work/w_${x.convId}`,
      `sanad_status_link_heads/${x.convId}`]) assert.equal((await db.doc(path).get()).exists, false, path);
    // Scrubbed tombstones.
    const wiped = (await db.doc(`sanad_handoffs/h_${x.convId}`).get()).data()!; assert.deepEqual([wiped.noteAr, wiped.findingAr, wiped.receipt], ['', null, null]);
    assert.deepEqual((await db.doc(`gateway_messages/m_${x.convId}`).get()).data()!.content, { purged: true });
    const files = await db.collection('sanad_files').where('subjectKey', '==', x.subjectId).get();
    assert(files.size > 0 && files.docs.every(d => d.data().status === 'purged'));
    assert.equal(f.blobStore.calls.delete.length >= files.size, true, 'private blobs deleted');
    // Kept on purpose, with no customer content.
    assert.equal((await db.doc(`sanad_consents/${x.convId}_processing_in1`).get()).exists, true);
    assert.equal((await db.doc(`sanad_subscriptions/${x.convId}`).get()).exists, true);
    // All daily alerts follow the existing proof rule; only ids, enums, times and flags survive.
    assert.equal(SANAD_DATA_INVENTORY.sanad_alerts.rule, 'proof');
    for (const [path, data] of seed.filter(([path]) => path.startsWith('sanad_alerts/'))) {
      assert.deepEqual((await db.doc(path).get()).data(), data);
    }
    const allocationRun = seed.find(([path]) => path === `sanad_alloc_runs/${f.ymd}`)!;
    assert.deepEqual((await db.doc(allocationRun[0]).get()).data(), allocationRun[1],
      'per-customer refusal counters remain as content-free operational proof');
    const allocation = (await db.doc(`sanad_allocations/${x.a.allocId}`).get()).data()!;
    assert(!JSON.stringify(allocation).includes('مهندس مدني'));
    // Another customer is untouched.
    assert.equal((await db.doc(`sanad_forwards/fw_${other.convId}`).get()).exists, true);
    assert.equal((await db.doc(`sanad_tailored/${other.a.applicationId}`).get()).exists, true);
    // Nothing anywhere still holds the planted content (scan of every documented customer-data collection).
    for (const [collection, entry] of Object.entries(SANAD_DATA_INVENTORY)) {
      if (entry.rule === 'public' || entry.rule === 'config') continue;
      const rows = await db.collection(collection).limit(500).get();
      for (const row of rows.docs) assert(!JSON.stringify(row.data()).includes('01001234567'), `${collection}/${row.id} still holds the planted content`);
    }
    console.log('✓ erasure: access ends at once (subject, files, Gmail); the purge leaves only documented proofs and records');

    const fresh = await f.offer(), waitRef = db.doc(`sanad_waitlist/${fresh.convId}`);
    await waitRef.set({ convId: fresh.convId, atMs: before, status: 'waiting' });
    assert.equal((await f.send(fresh, 'امسح بياناتي', requestAt)).status, 'ok');
    const gatewayRef = db.doc(`gateway_conversations/${fresh.gatewayId}`);
    await gatewayRef.update({ 'sanad.erasureInputSeq': 17 });
    const barriers = (await gatewayRef.get()).data()!.sanad;
    assert(gatewayErasureActive(barriers));
    assert.equal(barriers.erasureRequestedAtMs, requestAt); assert.equal(barriers.erasureInboundAtMs, requestAt);
    assert.equal((await f.send(fresh, 'بدور على شغل', requestAt + 10)).status, 'ok');
    // A queued notice cannot authorize a fresh subject or clear either erasure barrier.
    const early = await f.send(fresh, 'موافق', requestAt + 15);
    assert.equal(early.status, 'ok'); if (early.status !== 'ok') throw new Error('Early consent turn failed');
    assert.equal(early.state.freshStartAtMs, null); assert(erasureActive(early.state));
    assert.equal(early.state.erasureRequestedAtMs, requestAt);
    assert(gatewayErasureActive((await gatewayRef.get()).data()!.sanad));
    await dispatchSanadOutbox(f.dispatch(requestAt + 16), { gatewayConversationId: fresh.gatewayId });
    assert.equal((await fresh.ref.get()).data()!.state.processingNotice.sentAtMs, requestAt + 16);
    const consented = await f.send(fresh, 'موافق', requestAt + 20);
    assert.equal(consented.status, 'ok'); if (consented.status !== 'ok') throw new Error('Fresh consent failed');
    assert.equal(consented.state.freshStartAtMs, requestAt + 20); assert.equal(erasureActive(consented.state), false);
    const gatewayFresh = (await gatewayRef.get()).data()!.sanad;
    assert.equal(gatewayFresh.freshStartAtMs, consented.state.freshStartAtMs);
    assert.equal(gatewayFresh.erasureRequestedAtMs, barriers.erasureRequestedAtMs);
    assert.equal(gatewayFresh.erasureInboundAtMs, barriers.erasureInboundAtMs);
    assert.equal(gatewayFresh.erasureInputSeq, 17); assert.equal(gatewayErasureActive(gatewayFresh), false);
    const proto = Object.getPrototypeOf(waitRef) as DocumentReference, originalGet = proto.get;
    let raced = false;
    const spy = mock.method(proto, 'get', async function (this: DocumentReference) {
      const snap = await originalGet.call(this);
      if (this.path === waitRef.path && !raced) {
        raced = true;
        // Force a staff re-add after the purge's read, before its delete. Return the stale snapshot.
        await waitRef.set({ convId: fresh.convId, atMs: requestAt + 1, status: 'waiting', track: 'engineering' });
      }
      return snap;
    });
    try {
      const racedPurge = await runSanadPurge({ db, blobStore: f.blobStore }, requestAt + 86_400_000);
      assert.equal(racedPurge.errors, 0); assert.equal(racedPurge.erasure, 1); assert.equal(raced, true);
    } finally { spy.mock.restore(); }
    assert.equal((await waitRef.get()).data()?.atMs, requestAt + 1);
    assert.equal((await fresh.ref.get()).data()?.state.erasureRequestedAtMs, requestAt);
    assert.equal((await fresh.ref.get()).data()?.state.freshStartAtMs, requestAt + 20);
    // Before the subscription it is asked about once (#142); the second time it is done.
    assert.equal((await f.send(fresh, 'امسح بياناتي', requestAt + 86_400_001)).status, 'ok');
    assert(!gatewayErasureActive((await gatewayRef.get()).data()!.sanad)); assert(!erasureActive((await fresh.ref.get()).data()!.state));
    assert.equal((await f.send(fresh, 'امسح بياناتي', requestAt + 86_400_002)).status, 'ok');
    assert(gatewayErasureActive((await gatewayRef.get()).data()!.sanad));
    assert(erasureActive((await fresh.ref.get()).data()!.state));
    console.log('✓ fresh consent persists at both levels, retains stale-input fences and a second erasure blocks again');
    console.log('✓ erasure preserves a waitlist re-add between the cutoff read and delete');
  } finally { await deleteApp(app); }
}
main().catch(error => { console.error(error); console.error('Erasure emulator suite failed'); process.exitCode = 1; });
