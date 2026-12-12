import './sanad-test-guard';
import assert from 'node:assert/strict';
import { restrictionHold } from '../sanad/gateway/restrictions';
import { wahaSendError, reachoutHoldUntil, replyHealthUntil } from '../gateway/waha-timelock';
import { sanadHealthUntil } from '../sanad/gateway/restriction-slot';

const HOUR = 60 * 60_000, now = 1_800_000_000_000;
for (const code of [463, 475]) {
  for (const [status, detail] of [[code, ''], [422, JSON.stringify({ error: { code } })],
    [500, `error code: ${code}`], [422, JSON.stringify({ message: `code ${code}` })]] as const) {
    assert.equal((wahaSendError('send', status, detail) as Error & { providerCode: number }).providerCode, code);
  }
  const end = now + HOUR;
  const parsed = wahaSendError('send', 422, JSON.stringify({ error: { code },
    reachoutTimelock: { isActive: true, timeEnforcementEnds: new Date(end).toISOString() } })) as Error & { reachoutTimelock: { endsAtMs: number } };
  assert.equal(parsed.reachoutTimelock.endsAtMs, end);
}
assert.equal((wahaSendError('send', 422, 'phone 475123') as Error & { providerCode?: number }).providerCode, undefined);
assert.equal(reachoutHoldUntil({ isActive: true, endsAtMs: null }, now), now + 5 * 60_000, 'shared caller default unchanged');
let hold = restrictionHold(now, null);
assert.equal(hold.endsAtMs, now + 6 * HOUR);
assert.equal(restrictionHold(now, now + HOUR).endsAtMs, now + HOUR, 'provider deadline wins');
assert.equal(restrictionHold(now, now + 24 * HOUR).endsAtMs, now + 24 * HOUR, 'late cycle reset must outlast the fallback');
hold = restrictionHold(now + HOUR, undefined, hold);
assert.equal(hold.defaultMs, 12 * HOUR);
hold = restrictionHold(now + 2 * HOUR, null, hold);
assert.equal(hold.defaultMs, 24 * HOUR);
hold = restrictionHold(now + 3 * HOUR, null, hold);
assert.equal(hold.defaultMs, 48 * HOUR);
hold = restrictionHold(now + 4 * HOUR, null, hold);
assert.equal(hold.defaultMs, 48 * HOUR);
assert.equal(restrictionHold(now + 29 * HOUR, null, hold).defaultMs, 6 * HOUR);
assert.equal(restrictionHold(now, NaN).endsAtMs, now + 6 * HOUR);
const health = { haltedUntilMs: now + HOUR, reachoutHold: { untilMs: now + HOUR, priorUntilMs: 0, lastFailureAtMs: null, haltedByKind: null } };
// Owner decision Dec 12: sales AI and Sanad replies continue during a pure reach-out hold.
assert.equal(sanadHealthUntil, replyHealthUntil, 'both reply paths share the same provenance helper');
assert.equal(sanadHealthUntil(health), 0, 'known provider hold is scoped to outreach');
assert.equal(sanadHealthUntil({ ...health, lastFailureAtMs: now }), now + HOUR, 'a new failure keeps the halt');
assert.equal(sanadHealthUntil({ ...health, haltedByKind: 'manual' }), now + HOUR);
assert.equal(sanadHealthUntil({ ...health, consecutiveFailures: 3 }), now + HOUR);
assert.equal(sanadHealthUntil({ haltedUntilMs: now + HOUR }), now + HOUR, 'unknown halt stays closed');
console.log('Passed WA restriction parsing and hold policy');
