import assert from 'node:assert/strict';
import { Timestamp, type Firestore, type DocumentReference, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { canAutomaticallyTransfer, needsBuyerCoverage, transferIfStillReleasable, markPresenceIfUnchanged, type HandoffCandidate } from '../server/ownership-handoff-guard';

const now = Date.parse('2026-10-06T12:00:00Z');
const at = (ms: number) => Timestamp.fromMillis(ms);
const candidate: HandoffCandidate = { assignedModerator: 'owner', unreadCount: 1, lastMessageDirection: 'inbound', lastMessageAt: at(now - 40 * 60_000) };
const stalePresence = { lastHeartbeatAt: at(now - 60 * 60_000), tabVisible: false };
const freshPresence = { lastHeartbeatAt: at(now), tabVisible: true };

async function main() {
  assert.equal(canAutomaticallyTransfer(candidate, 'owner', stalePresence, now), true);
  for (const changed of [
    { assignedModerator: 'manual-new-owner' }, { ownerLocked: true, ownerModerator: 'owner' },
    { ownerLocked: true }, { tags: ['completed'] }, { lastHumanReplyAt: at(now - 1_000) },
    { unreadCount: 0 }, { lastMessageDirection: 'outbound' }, { lastMessageAt: at(now - 25 * 60 * 60_000) },
  ]) assert.equal(canAutomaticallyTransfer({ ...candidate, ...changed }, 'owner', stalePresence, now), false, JSON.stringify(changed));
  assert.equal(canAutomaticallyTransfer(candidate, 'owner', freshPresence, now), false);
  const buyer = { ...candidate, ownerLocked: true, ownerModerator: 'owner', coverageSince: at(now - 35 * 60_000) };
  assert.equal(needsBuyerCoverage(buyer, now), true);
  assert.equal(needsBuyerCoverage({ ...buyer, lastMessageDirection: 'outbound' }, now), false);
  console.log('✓ purchases (including legacy markers), fresh replies, heartbeat, reassignment and answered rows block automatic transfer');

  // Optimistic transaction fixture: the first attempt sees the cron candidate, then
  // a concurrent purchase wins before commit. Retried reads must veto the stale write.
  let stored = { ...candidate }, version = 1, committed = 0, attempts = 0;
  const reference = { path: 'whatsapp_conversations/c' } as DocumentReference;
  const db = {
    collection: () => ({ doc: () => ({ path: 'moderator_presence/owner' }) }),
    runTransaction: async (body: (tx: unknown) => Promise<boolean>) => {
      for (;;) {
        attempts++; const observed = version; let write: Record<string, unknown> | undefined;
        const result = await body({
          get: async (ref: { path: string }) => ref.path.startsWith('moderator_presence')
            ? { data: () => stalePresence }
            : { exists: true, data: () => ({ ...stored }) },
          update: (_ref: unknown, data: Record<string, unknown>) => { write = data; },
        });
        if (attempts === 1) { stored = { ...stored, ownerLocked: true, ownerModerator: 'owner' }; version++; }
        if (observed !== version) continue;
        if (write) committed++;
        return result;
      }
    },
  } as unknown as Firestore;
  assert.equal(await transferIfStillReleasable(db, reference, 'owner', { id: 'next', name: 'Next' }, () => now), false);
  assert.equal(attempts, 2); assert.equal(committed, 0); assert.equal(stored.assignedModerator, 'owner');
  console.log('✓ concurrent purchase wins and a transaction retry rechecks before committing assignment/provenance');

  let liveState = { status: 'online', tabVisible: true, lastHeartbeatAt: at(now) }, liveVersion = at(now);
  const snapshotVersion = at(now - 10 * 60_000);
  const doc = {
    updateTime: snapshotVersion,
    ref: { update: async (data: Record<string, unknown>, precondition: { lastUpdateTime: Timestamp }) => {
      assert.equal(precondition.lastUpdateTime, snapshotVersion);
      if (!precondition.lastUpdateTime.isEqual(liveVersion)) throw Object.assign(new Error('changed'), { code: 9 });
      liveState = { ...liveState, ...data };
    } },
  } as unknown as QueryDocumentSnapshot;
  assert.equal(await markPresenceIfUnchanged(doc, 'offline'), 'changed');
  assert.equal(liveState.status, 'online'); assert.equal(liveState.tabVisible, true);
  liveVersion = snapshotVersion;
  assert.equal(await markPresenceIfUnchanged(doc, 'offline'), 'updated');
  assert.equal(liveState.status, 'offline'); assert.equal(liveState.tabVisible, false);
  const brokenDoc = { ...doc, ref: { update: async () => { throw Object.assign(new Error('permission denied'), { code: 7 }); } } } as unknown as QueryDocumentSnapshot;
  await assert.rejects(markPresenceIfUnchanged(brokenDoc, 'away'), /permission denied/);
  console.log('✓ fresh heartbeat wins stale sweep; guarded write succeeds only for unchanged state; infrastructure failures stay visible');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
