import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { llmBillsBooked, withLlmBudget } from '../sanad/llm/budgeted';
import { fakeProvider } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { sanadLog } from '../sanad/redact';
import { DEFAULT_CAPS, periodKey } from '../sanad/budget/ledger';

// Audit B8: when settleBudget fails, the reservation must not be swallowed silently.
// settleOrAlert retries once; a transient failure still settles, and a persistent failure
// leaves the reservation visibly stuck AND raises an Ops error — while the customer's
// answer is still returned.
type DocData = Record<string, unknown>;
function stagedDb() {
  const docs = new Map<string, DocData>();
  const control = { failSettleTransactions: 0 }; // number of settle transactions to fail (Infinity = all)
  const makeRef = (path: string): Record<string, unknown> => ({
    path, id: path.split('/').at(-1),
    collection: (name: string) => ({ doc: (id: string) => makeRef(`${path}/${name}/${id}`) }),
    get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
  });
  const db = {
    doc: (path: string) => makeRef(path),
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const staged = new Map<string, DocData | null>();
      let touchesReservationUpdate = false;
      const tx = {
        get: async (ref: { path: string }) => staged.has(ref.path)
          ? { exists: staged.get(ref.path) !== null, data: () => staged.get(ref.path) ?? undefined }
          : { exists: docs.has(ref.path), data: () => docs.get(ref.path) },
        set: (ref: { path: string }, data: DocData, opts?: { merge?: boolean }) => {
          staged.set(ref.path, opts?.merge ? { ...docs.get(ref.path), ...structuredClone(data) } : structuredClone(data));
        },
        create: (ref: { path: string }, data: DocData) => { staged.set(ref.path, structuredClone(data)); },
        update: (ref: { path: string }, data: DocData) => {
          if (ref.path.includes('/reservations/')) touchesReservationUpdate = true;
          staged.set(ref.path, { ...docs.get(ref.path), ...structuredClone(data) });
        },
      };
      const result = await work(tx);
      if (touchesReservationUpdate && control.failSettleTransactions > 0) {
        control.failSettleTransactions--;
        throw new Error('synthetic settle outage');
      }
      for (const [path, data] of staged) { if (data === null) docs.delete(path); else docs.set(path, data); }
      return result;
    },
  };
  return { db: db as unknown as Firestore, docs, control };
}

const req: SanadStructuredRequest<{ a: number }> = {
  label: 'settle-test', system: 's', user: 'u', schema: z.object({ a: z.number() }), dataClass: 'customer', maxTokens: 100,
};
const nowMs = Date.parse('2026-11-22T12:00:00Z');
const ledgerOf = (docs: Map<string, DocData>) => [...docs.entries()].find(([p]) => p.startsWith('sanad_budget/llm_'))?.[1];
const reservationOf = (docs: Map<string, DocData>) => [...docs.entries()].find(([p]) => p.includes('/reservations/'))?.[1];

async function main() {
  // 1) One transient settle failure: the retry settles, nothing leaks.
  {
    const { db, docs, control } = stagedDb();
    control.failSettleTransactions = 1;
    const provider = withLlmBudget(fakeProvider({ a: 1 }, { id: 'anthropic', model: 'claude-haiku-5-5' }), { db, pool: 'paid', nowMs });
    const answer = await provider.structured(req);
    assert.ok(answer);
    assert.equal(reservationOf(docs)?.state, 'settled', 'a transient settle failure must be recovered by the retry');
    const ledger = ledgerOf(docs)!;
    assert.equal(ledger.reserved, 0);
    assert.ok((ledger.spent as number) > 0);
  }
  // 2) Persistent settle failure: the answer is still returned, the stuck reservation stays
  // visible in the ledger, and an Ops error is raised (previously it vanished silently).
  {
    const { db, docs, control } = stagedDb();
    control.failSettleTransactions = Infinity;
    const provider = withLlmBudget(fakeProvider({ a: 1 }, { id: 'anthropic', model: 'claude-haiku-5-5' }), { db, pool: 'paid', nowMs });
    const originalError = console.error;
    const logs: string[] = [];
    console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
    try {
      const answer = await provider.structured(req);
      assert.ok(answer, 'a settle failure must not fail the customer call');
    } finally { console.error = originalError; }
    assert.match(logs.join('\n'), /settle unconfirmed/i, 'a persistent settle failure must raise an Ops alert');
    assert.equal(reservationOf(docs)?.state, 'reserved', 'the unconfirmed reservation stays visible, not silently dropped');
    assert.ok((ledgerOf(docs)!.reserved as number) > 0);
  }
  // 3) S4#14: a turn stamped before Cairo midnight whose fallback runs after it books the NEW period.
  {
    const { db, docs } = stagedDb();
    const turnMs = Date.parse('2026-12-31T21:59:55Z'), fallbackMs = Date.parse('2026-12-31T22:00:10Z');
    const anchor = DEFAULT_CAPS.llm.anchorDay;
    assert.notEqual(periodKey(turnMs, anchor), periodKey(fallbackMs, anchor), 'fixture must straddle a period boundary');
    const provider = withLlmBudget(fakeProvider({ a: 1 }, { id: 'anthropic', model: 'claude-haiku-5-5' }),
      { db, pool: 'paid', nowMs: turnMs, clock: () => fallbackMs });
    assert.ok(await provider.structured(req));
    const ledgers = [...docs.keys()].filter(p => p.startsWith('sanad_budget/llm_') && p.split('/').length === 2);
    assert.equal(ledgers.length, 1); assert(ledgers[0].includes(periodKey(fallbackMs, anchor)), ledgers[0]);
  }
  // 4) #176: a customer waits for the answer and not for its bill; the bill is booked all the same, also after a failure on the way.
  {
    const { db, docs, control } = stagedDb();
    control.failSettleTransactions = 1;
    const provider = withLlmBudget(fakeProvider({ a: 1 }, { id: 'anthropic', model: 'claude-haiku-5-5' }), { db, pool: 'paid', nowMs });
    assert.ok(await provider.structured({ ...req, settleLater: true }));
    assert.equal(reservationOf(docs)?.state, 'reserved', 'the answer came first');
    await llmBillsBooked();
    assert.equal(reservationOf(docs)?.state, 'settled'); assert.equal(ledgerOf(docs)!.reserved, 0); assert.ok((ledgerOf(docs)!.spent as number) > 0);
  }
  sanadLog.info('test', 'budget settle: retry recovers transient failures; persistent failures alert Ops (B8)');
}
main().catch((error) => { sanadLog.error('test', 'budget settle suite failed', error); process.exitCode = 1; });
