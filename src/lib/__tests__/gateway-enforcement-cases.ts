import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { normalizeReachoutTimelock, persistReachoutTimelock, persistSendEnforcement, wahaSendError } from '../gateway/waha-timelock';
import { holdRestriction, restrictionHold } from '../sanad/gateway/restrictions';
import { decideSendSlot } from '../gateway/gateway-autosend';

export async function gatewayEnforcementCases(db: Firestore) {
  const now = 1_800_000_000_000, end = now + 24 * 60 * 60_000, session = 'synthetic-enforcement-p3';
  const raw = { isActive: true, timeEnforcementEnds: end / 1000 };
  for (const shape of [{ payload: { data: { reachoutTimelock: raw } } }, { data: { reachoutTimelock: raw } },
    { me: { reachoutTimelock: raw } }, { reachoutTimelock: raw }])
    assert.deepEqual(normalizeReachoutTimelock(shape), { isActive: true, endsAtMs: end });
  const cap = { cappingStatus: 'CAPPED', cycleEnd: String(end / 1000) };
  for (const shape of [{ payload: { data: { messageCapping: cap } } }, { me: { messageCapping: cap } }, { messageCapping: cap }, cap]) {
    const lock = normalizeReachoutTimelock(shape)!;
    assert.deepEqual(lock, { isActive: true, endsAtMs: end });
    await persistReachoutTimelock(db, session, lock, now);
    assert.equal((await db.doc(`gateway_number_health/${session}`).get()).data()!.haltedUntilMs, end);
  }
  assert.equal(normalizeReachoutTimelock({ me: { messageCapping: { ...cap, cappingStatus: 'FIRST_WARNING' } } })?.isActive, false);
  assert.deepEqual(normalizeReachoutTimelock({ me: { reachoutTimelock: { isActive: false }, messageCapping: cap } }),
    { isActive: true, endsAtMs: end }, 'an inactive lock must not hide a simultaneous cap');
  for (const [status, body] of [[475, { data: { cycleEnd: end / 1000 } }],
    [422, { error: { code: 475, data: { messageCapping: cap } } }],
    [422, { payload: { data: { code: 475, messageCapping: cap } } }]] as const) {
    const error = wahaSendError('synthetic-send', status, JSON.stringify(body));
    assert.equal((error as Error & { providerCode: number }).providerCode, 475);
    const lock = (error as Error & { reachoutTimelock: { endsAtMs: number } }).reachoutTimelock;
    assert.equal(lock.endsAtMs, end);
    assert.equal(restrictionHold(now, lock.endsAtMs).endsAtMs, end, 'provider cycle beyond fallback is retained');
  }
  await persistSendEnforcement(db, 'synthetic-send-rejection', wahaSendError('synthetic-send', 475,
    JSON.stringify({ data: { cycleEnd: end / 1000 } })), now);
  assert.equal((await db.doc('gateway_number_health/synthetic-send-rejection').get()).data()!.haltedUntilMs, end);
  await persistSendEnforcement(db, 'synthetic-send-fallback', wahaSendError('synthetic-send', 475, ''), now);
  assert.equal((await db.doc('gateway_number_health/synthetic-send-fallback').get()).data()!.haltedUntilMs, now + 6 * 60 * 60_000);
  for (const code of [463, 475] as const) {
    const rejectedSession = `synthetic-sanad-rejection-${code}`, healthRef = db.doc(`gateway_number_health/${rejectedSession}`);
    assert.equal((await holdRestriction(db, rejectedSession, code, now, end)).endsAtMs, end);
    assert.equal((await healthRef.get()).exists, false, 'Sanad rejection never creates shared health');
    assert.equal(decideSendSlot({ day: {}, health: {} },
      { session: rejectedSession, kind: 'ai', dailyCap: 80, minGapMs: 0 }, now).allowed, true);
    await healthRef.set({ consecutiveFailures: 1, lastFailureAtMs: now - 1 });
    const before = (await healthRef.get()).data();
    await holdRestriction(db, rejectedSession, code, now + 1, end);
    assert.deepEqual((await healthRef.get()).data(), before, 'existing shared health is untouched too');
  }
  await persistReachoutTimelock(db, session, { isActive: true, endsAtMs: now + 60_000 }, now);
  assert.equal((await db.doc(`gateway_number_health/${session}`).get()).data()!.haltedUntilMs, end, 'a shorter update cannot shorten the shared hold');
  assert.equal((await db.doc(`gateway_sessions/${session}`).get()).data()!.reachoutTimelock.endsAtMs, end);
  assert.equal((await holdRestriction(db, session, 475, now)).endsAtMs, end, 'a bare rejection retains the already known later cycle deadline');
}
