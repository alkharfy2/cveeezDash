import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { cairoAt } from '../sanad/alloc/config';
import { markDigestDelivered, reserveAllocation, sweepAllocations } from '../sanad/alloc/ledger';
import type { TailoredRecord } from '../sanad/cv/application';
import { runDigests } from '../sanad/daily/digest';
import { digestIdFor } from '../sanad/daily/store';
import type { Digest } from '../sanad/daily/types';
import { dailyFixture as fixture, env, runtime } from './sanad-daily-fixtures';

// (هـ) DECISIONS #86: a kit released undelivered may be re-offered exactly once, with its link;
// a second undelivered release is final.
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped manual-jobs emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  const projectId = `demo-manual-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try {
    const f = await fixture(getFirestore(app));
    const c = await f.customer();
    const x = await f.offer(c, false, 'kit');
    const first = await f.allocation(x.a.allocId);
    assert.equal(first.kitReoffers ?? 0, 0, 'a first reservation is not a re-offer');

    // Day 1: the list was delivered, the kit was never approved, the deliver deadline passes.
    await markDigestDelivered(f.db, [x.a.applicationId], { atMs: f.start + 30 * 60_000 });
    const day2 = '2026-11-24';
    await sweepAllocations(f.db, { nowMs: cairoAt(day2, '01:00'), budgetMs: 60_000, limit: 50 });
    const released = await f.allocation(x.a.allocId);
    assert.equal(released.state, 'released'); assert.equal(released.releaseReason, 'kit_undelivered');

    // Day 2: the same job may be reserved again — once — and the new digest shows it with its link.
    const again = await reserveAllocation(f.db, { convId: c.convId, vacancyId: x.a.vacancyId,
      sourcePostingId: x.a.sourcePostingId, channel: 'kit', score: 90, tieBreak: 'test',
      policyVersion: 'test', runId: 'manual-reoffer', nowMs: cairoAt(day2, '10:00') });
    assert.equal(again.status, 'reserved', 'the first undelivered release allows one re-offer');
    if (again.status !== 'reserved') return;
    const second = await f.allocation(again.allocId);
    assert.equal(second.kitReoffers, 1, 'the re-offer is counted on the new allocation');
    assert.equal(second.version, 2);
    const record = (await f.db.doc(`sanad_tailored/${x.a.applicationId}`).get()).data() as TailoredRecord;
    await f.db.doc(`sanad_tailored/${second.applicationId}`).set({ ...record, applicationId: second.applicationId, allocVersion: 2 });
    await f.db.doc(`sanad_alloc_runs/${day2}`).set({ state: 'complete' });
    await runDigests({ db: f.db, blobStore: f.blobStore, env, runtime, prepare: f.deps.prepare },
      { nowMs: cairoAt(day2, '10:00') });
    const digest = (await f.db.doc(`sanad_digests/${digestIdFor(c.convId, day2)}`).get()).data() as Digest;
    const item = digest.items.find(i => i.allocId === second.allocId);
    assert(item, 'the re-offered kit appears in the next day digest');
    assert.equal(item.applyUrl, 'https://example.test/apply', 'the re-offer carries its apply link (أ)');

    // Day 2 again unapproved: a second undelivered release closes the job for this customer.
    await markDigestDelivered(f.db, [second.applicationId], { atMs: cairoAt(day2, '10:30') });
    const day3 = '2026-11-25';
    await sweepAllocations(f.db, { nowMs: cairoAt(day3, '01:00'), budgetMs: 60_000, limit: 50 });
    const released2 = await f.allocation(second.allocId);
    assert.equal(released2.state, 'released'); assert.equal(released2.releaseReason, 'kit_undelivered');
    const third = await reserveAllocation(f.db, { convId: c.convId, vacancyId: x.a.vacancyId,
      sourcePostingId: x.a.sourcePostingId, channel: 'kit', score: 90, tieBreak: 'test',
      policyVersion: 'test', runId: 'manual-reoffer-2', nowMs: cairoAt(day3, '10:00') });
    assert.equal(third.status, 'refused', 'a second undelivered release is final');
    if (third.status === 'refused') assert.equal(third.reason, 'final_release');
    console.log('✓ (هـ) an undelivered kit is re-offered once with its link, then refused as final_release');
  } finally { await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
