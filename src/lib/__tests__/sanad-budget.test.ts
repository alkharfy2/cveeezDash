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

  // B7 / DECISIONS #40: per-provider caps inside the total. Anthropic $5, Gemini $10 by default.
  assert.deepEqual(DEFAULT_CAPS.llm.providerCaps, { anthropic: 5_000_000, 'gemini-paid': 30_000_000 });
  // #176: reading every message has a ceiling of its own, below Claude's, so the CVs and the answers keep their share.
  assert.deepEqual(DEFAULT_CAPS.llm.taskCaps, { 'sanad.read-turn': 3_500_000, 'sanad.voice-free': 1_000_000 });
  const tCaps = { ...caps, taskCaps: { reader: 10 } }, read9 = { ...EMPTY_LEDGER, spent: 60, tasks: { reader: { calls: 9, spent: 9 }, other: { calls: 1, spent: 51 } } };
  assert.equal(evaluateReserve(read9, 1, 'paid', tCaps, 'anthropic', 'reader').ok, true);
  assert.equal(evaluateReserve(read9, 2, 'paid', tCaps, 'anthropic', 'reader').reason, 'task_cap');
  for (const task of ['other', undefined]) assert.equal(evaluateReserve(read9, 2, 'paid', tCaps, 'anthropic', task).ok, true, 'the others go on');
  assert.equal(evaluateReserve(EMPTY_LEDGER, 1, 'paid', { ...tCaps, taskCaps: { reader: -1 } }).reason, 'invalid_caps');
  const pCaps = { total: 1_000, freePool: 300, anchorDay: 1, providerCaps: { anthropic: 100, 'gemini-paid': 200 } };
  assert.equal(evaluateReserve(EMPTY_LEDGER, 100, 'paid', pCaps, 'anthropic').ok, true);
  assert.equal(evaluateReserve(EMPTY_LEDGER, 101, 'paid', pCaps, 'anthropic').reason, 'provider_cap');
  assert.equal(evaluateReserve(EMPTY_LEDGER, 101, 'paid', pCaps, 'gemini-paid').ok, true, 'each provider has its own ceiling');
  assert.equal(evaluateReserve(EMPTY_LEDGER, 900, 'paid', pCaps, 'groq-whisper').ok, true, 'an uncapped provider is bounded only by the total');
  assert.equal(evaluateReserve(EMPTY_LEDGER, 900, 'paid', pCaps).ok, true, 'no provider named → no provider cap');
  const pReserved = evaluateReserve(EMPTY_LEDGER, 60, 'paid', pCaps, 'anthropic');
  assert.deepEqual(pReserved.next?.providers, { anthropic: { reserved: 60, spent: 0 } });
  const pSettled = evaluateSettle(pReserved.next!, 60, 'paid', 50, 'anthropic');
  assert.deepEqual(pSettled.providers, { anthropic: { reserved: 0, spent: 50 } });
  assert.equal(evaluateReserve(pSettled, 51, 'paid', pCaps, 'anthropic').reason, 'provider_cap', 'settled spend still counts toward the provider cap');
  assert.equal(evaluateReserve(pSettled, 50, 'paid', pCaps, 'anthropic').ok, true);
  for (const bad of [{ anthropic: -1 }, { anthropic: 1.5 }, { anthropic: NaN }]) {
    assert.equal(evaluateReserve(EMPTY_LEDGER, 1, 'paid', { ...pCaps, providerCaps: bad }).reason, 'invalid_caps');
  }
  sanadLog.info('test', '✓ provider caps: per-provider ceilings inside the total (#40)');

  // What the money was for: settled calls per task. An older reservation without a task keeps the totals there are.
  const first = evaluateSettle({ reserved: 60, spent: 0, freeUsed: 0 }, 60, 'paid', 50, 'anthropic', 'sanad.sales-answer');
  assert.deepEqual(first.tasks, { 'sanad.sales-answer': { calls: 1, spent: 50 } });
  const second = evaluateSettle({ ...first, reserved: 20 }, 20, 'paid', null, 'gemini-paid', 'sanad.sales-answer');
  assert.deepEqual(second.tasks, { 'sanad.sales-answer': { calls: 2, spent: 70 } }, 'an unknown cost keeps the whole reservation, here too');
  assert.deepEqual(evaluateSettle({ ...second, reserved: 5 }, 5, 'paid', 5, 'gemini-paid').tasks, second.tasks);
  assert.equal('tasks' in evaluateSettle({ reserved: 5, spent: 0, freeUsed: 0 }, 5, 'paid', 5), false);
  assert.deepEqual(evaluateReserve(second, 10, 'paid', pCaps, 'anthropic').next?.tasks, second.tasks, 'a new reservation does not erase them');
  sanadLog.info('test', '✓ spend per task');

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
