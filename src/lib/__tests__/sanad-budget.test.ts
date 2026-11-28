// B0 spend guard — pure rules (L1). The concurrency proof is sanad-emu-budget.test.ts (L2).
import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { sanadLog } from '../sanad/redact';
import { reserveBudget, DEFAULT_CAPS, EMPTY_LEDGER, evaluateReserve, evaluateSettle, periodKey } from '../sanad/budget/ledger';

const caps = { total: 100, freePool: 30, anchorDay: 1 };

async function main() {
  const malformedCaps = [
    ...[NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].flatMap((value) => [{ ...caps, total: value }, { ...caps, freePool: value }]),
    { ...caps, freePool: 101 },
    ...[0, 31, 1.5, NaN, Infinity].map((anchorDay) => ({ ...caps, anchorDay })),
  ];
  const noFirestore = { doc() { assert.fail('invalid caps must be denied before Firestore access'); } } as unknown as Firestore;
  for (const invalid of malformedCaps) {
    for (const pool of ['free', 'paid'] as const) {
      assert.deepEqual(evaluateReserve(EMPTY_LEDGER, 1, pool, invalid), { ok: false, reason: 'invalid_caps', crossed: [] });
      assert.deepEqual(await reserveBudget(noFirestore, { api: 'llm', pool, amount: 1, attemptId: 'invalid', caps: invalid }),
        { ok: false, reason: 'invalid_caps', crossed: [] });
    }
  }
  // Transaction failures are infrastructure denials, distinct from an exhausted cap.
  const storeDown = {
    doc() { return { collection: () => ({ doc: () => ({}) }) }; },
    async runTransaction() { throw new Error('SYNTHETIC PRIVATE CV PROSE'); },
  } as unknown as Firestore;
  const originalError = console.error;
  const logs: string[] = [];
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  try {
    const denied = await reserveBudget(storeDown, { api: 'llm', pool: 'paid', amount: 1, attemptId: 'store-down', caps });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, 'store_error', 'transaction failure reports store unavailability');
    assert.match(logs.join('\n'), /store_error/);
    assert.doesNotMatch(logs.join('\n'), /SYNTHETIC PRIVATE CV PROSE/);
  } finally { console.error = originalError; }
  // Reserve within caps.
  const a = evaluateReserve(EMPTY_LEDGER, 20, 'paid', caps);
  assert.equal(a.ok, true);
  assert.deepEqual(a.next, { reserved: 20, spent: 0, freeUsed: 0 });
  // Unknown or non-positive bounds fail closed.
  for (const bad of [0, -1, NaN, Infinity, 1.5]) assert.equal(evaluateReserve(EMPTY_LEDGER, bad, 'paid', caps).reason, 'invalid_amount', String(bad));
  // Total cap counts reserved + spent.
  assert.equal(evaluateReserve({ reserved: 50, spent: 45, freeUsed: 0 }, 6, 'paid', caps).reason, 'total_cap');
  assert.equal(evaluateReserve({ reserved: 50, spent: 45, freeUsed: 0 }, 5, 'paid', caps).ok, true);
  // The free pool can't grow past its ceiling, but paid work still runs (X2: previews never starve subscribers).
  const freeFull = { reserved: 0, spent: 30, freeUsed: 30 };
  assert.equal(evaluateReserve(freeFull, 1, 'free', caps).reason, 'free_pool_cap');
  assert.equal(evaluateReserve(freeFull, 60, 'paid', caps).ok, true);
  // An API with no budget is off.
  assert.equal(evaluateReserve(EMPTY_LEDGER, 1, 'paid', DEFAULT_CAPS.apify).reason, 'api_off');
  // Usage share for the 50% / 80% alerts.
  assert.equal(evaluateReserve({ reserved: 0, spent: 70, freeUsed: 0 }, 10, 'paid', caps).usedShare, 0.8);
  sanadLog.info('test', '✓ reserve: worst case before the call; total cap; free pool ceiling; unknown bounds fail closed');

  // Settle: actual replaces the reservation; ambiguous keeps the whole reservation as spent.
  assert.deepEqual(evaluateSettle({ reserved: 20, spent: 0, freeUsed: 0 }, 20, 'paid', 7), { reserved: 0, spent: 7, freeUsed: 0 });
  assert.deepEqual(evaluateSettle({ reserved: 20, spent: 0, freeUsed: 20 }, 20, 'free', null), { reserved: 0, spent: 20, freeUsed: 20 });
  assert.deepEqual(evaluateSettle({ reserved: 20, spent: 0, freeUsed: 20 }, 20, 'free', 5), { reserved: 0, spent: 5, freeUsed: 5 });
  sanadLog.info('test', '✓ settle: reported usage, or the full reservation when the attempt is ambiguous');

  // Billing periods (Cairo): JSearch's free plan renews on the 21st.
  const at = (iso: string) => Date.parse(`${iso}+02:00`);
  assert.equal(periodKey(at('2026-11-21T01:00:00'), 21), '2026-11-21');
  assert.equal(periodKey(at('2026-12-20T23:59:00'), 21), '2026-11-21');
  assert.equal(periodKey(at('2026-12-21T00:00:00'), 21), '2026-12-21');
  assert.equal(periodKey(at('2027-01-05T10:00:00'), 21), '2026-12-21', 'year rollback');
  assert.equal(periodKey(at('2026-11-30T23:30:00'), 1), '2026-11-01');
  assert.equal(periodKey(at('2026-12-01T00:30:00'), 1), '2026-12-01', 'Cairo midnight, not UTC');
  sanadLog.info('test', '✓ periods: anchored billing months in Cairo time');
}

main().catch((err) => {
  sanadLog.error('test', 'budget rules failed', err);
  process.exitCode = 1;
});
