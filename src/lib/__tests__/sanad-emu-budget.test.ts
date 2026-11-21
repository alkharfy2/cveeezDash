// L2 (emulator only): the spend guard holds under concurrency — `cd C:\cvz; npm run test:emu`.
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { sanadLog } from '../sanad/redact';
import { reserveBudget, settleBudget } from '../sanad/budget/ledger';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    sanadLog.info('test', '- skipped: FIRESTORE_EMULATOR_HOST not set (run `npm run test:emu`)');
    return;
  }
  const app = initializeApp({ projectId: 'demo-sanad' }, `sanad-emu-budget-${Date.now()}`);
  const db = getFirestore(app);
  for (const caps of [
    { total: NaN, freePool: 0, anchorDay: 1 }, { total: Infinity, freePool: 0, anchorDay: 1 },
    { total: -1, freePool: 0, anchorDay: 1 }, { total: 10, freePool: -1, anchorDay: 1 },
    { total: 10, freePool: NaN, anchorDay: 1 }, { total: 10, freePool: Infinity, anchorDay: 1 },
    { total: 10, freePool: 11, anchorDay: 1 },
    ...[0, 31, 1.5].map((anchorDay) => ({ total: 10, freePool: 4, anchorDay })),
  ]) {
    assert.equal((await reserveBudget(db, { api: 'llm', pool: 'paid', amount: 1, attemptId: 'invalid-caps', caps })).reason, 'invalid_caps');
  }
  // Each `emulators:exec` run starts empty, so fixed ids are fine.
  const iso = { total: 10, freePool: 4, anchorDay: 1 };
  const api2 = 'serpapi' as const;
  const now2 = Date.parse('2026-11-22T10:00:00+02:00');
  const tag = 'run';

  // 20 racing paid reservations on a fresh ledger with cap 10: contention may deny some (fail closed),
  // but never more than the cap may win.
  const race = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    reserveBudget(db, { api: 'jsearch', pool: 'paid', amount: 1, attemptId: `r${i}`, caps: iso, nowMs: now2 })));
  const won = race.filter((r) => r.ok).length;
  assert.ok(won >= 1 && won <= 10, `0 < winners ≤ cap, got ${won}`);
  // Top up sequentially: the ledger must stop at exactly the cap.
  for (let i = 0; i < 20; i++) await reserveBudget(db, { api: 'jsearch', pool: 'paid', amount: 1, attemptId: `s${i}`, caps: iso, nowMs: now2 });
  const j = (await db.doc(`sanad_budget/jsearch_${race[0].period}`).get()).data()!;
  assert.equal(j.reserved + j.spent, 10, 'ledger stops exactly at the cap');

  // Free pool ceiling, then paid still runs.
  const free = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    reserveBudget(db, { api: api2, pool: 'free', amount: 1, attemptId: `f${tag}-${i}`, caps: iso, nowMs: now2 })));
  assert.ok(free.filter((r) => r.ok).length <= 4, 'free pool never passes its ceiling');
  for (let i = 0; i < 10; i++) await reserveBudget(db, { api: api2, pool: 'free', amount: 1, attemptId: `g${i}`, caps: iso, nowMs: now2 });
  for (let i = 0; i < 10; i++) await reserveBudget(db, { api: api2, pool: 'paid', amount: 1, attemptId: `q${tag}-${i}`, caps: iso, nowMs: now2 });
  const s = (await db.doc(`sanad_budget/${api2}_${free[0].period}`).get()).data()!;
  assert.equal(s.freeUsed, 4, 'free pool stops at 4');
  assert.equal(s.reserved + s.spent, 10, 'paid work used the remaining 6 — not blocked by free');
  // A reused attempt id is refused; settle is idempotent.
  const again = await reserveBudget(db, { api: api2, pool: 'paid', amount: 1, attemptId: `q${tag}-0`, caps: iso, nowMs: now2 });
  assert.equal(again.ok, false);
  const period = free[0].period!;
  // q-0 was reserved sequentially, so it exists.
  assert.equal(await settleBudget(db, { api: api2, period, attemptId: `q${tag}-0`, actual: 1 }), true);
  assert.equal(await settleBudget(db, { api: api2, period, attemptId: `q${tag}-0`, actual: 1 }), false, 'second settle is a no-op');
  const doc = (await db.doc(`sanad_budget/${api2}_${period}`).get()).data()!;
  assert.equal(doc.reserved + doc.spent, 10, 'reserved + spent never exceeds the total');
  sanadLog.info('test', '✓ 20 racing reservations respect the cap; free pool ceiling holds; paid still runs; settle once');
  await deleteApp(app);
}

main().catch((err) => {
  sanadLog.error('test', 'emulator budget failed', err);
  process.exitCode = 1;
});
