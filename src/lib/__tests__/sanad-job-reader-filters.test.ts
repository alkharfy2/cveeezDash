import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore, Query } from 'firebase-admin/firestore';
import { countMcpJobs, isSanadJobCollection, mcpJobVisible } from '../mcp/job-visibility';
import { sanadLog } from '../sanad/redact';

type Row = { synthetic?: unknown; channel: string };
type Clause = [string, string, unknown];
const rows: Row[] = [
  { synthetic: true, channel: 'email' }, { synthetic: true, channel: 'site' },
  { channel: 'email' }, { synthetic: false, channel: 'site' },
  { synthetic: null, channel: 'email' }, { synthetic: 'true', channel: 'site' },
];

// Case: MCP hides only explicit synthetic job documents, leaving other collections and legacy jobs alone.
for (const collection of ['sanad_vacancies', 'sanad_postings']) {
  assert(isSanadJobCollection(collection));
  assert(!mcpJobVisible(collection, { synthetic: true }));
  for (const synthetic of [undefined, false, null, 'true', 1]) assert(mcpJobVisible(collection, { synthetic }));
}
assert(!isSanadJobCollection('other'));
assert(mcpJobVisible('other', { synthetic: true }));

// Only aggregate requests are supported by this fake; no Firestore SDK, emulator or transport is used.
let transactions = 0, aggregates = 0;
const query = (clauses: Clause[] = []): Query => ({
  where: (field: string, op: string, value: unknown) => query([...clauses, [field, op, value]]),
  count: () => ({ clauses }),
} as unknown as Query);
const db = {
  async runTransaction(run: (tx: unknown) => Promise<number>, options: { readOnly: boolean }) {
    transactions++; assert.equal(options.readOnly, true);
    const snapshot = [...rows];
    return run({ async get(aggregate: { clauses: Clause[] }) {
      aggregates++;
      const count = snapshot.filter(row => aggregate.clauses.every(([field, op, value]) => {
        assert.equal(op, '=='); return row[field as keyof Row] === value;
      })).length;
      return { data: () => ({ count }) };
    } });
  },
} as unknown as Firestore;

async function main() {
  // Case: filtered counts retain absent/false/non-boolean markers and respect the caller's filters.
  assert.equal(await countMcpJobs(db, query()), 4);
  assert.equal(await countMcpJobs(db, query([['channel', '==', 'email']])), 2);
  assert.equal(await countMcpJobs(db, query([['channel', '==', 'site']])), 2);
  assert.equal(await countMcpJobs(db, query([['synthetic', '==', true]])), 0);
  assert.equal(await countMcpJobs(db, query([['synthetic', '==', false]])), 1);
  assert.equal(await countMcpJobs(db, query([['channel', '==', 'missing']])), 0);
  assert.equal(transactions, 6); assert.equal(aggregates, 12);
  sanadLog.info('job-reader-filter-test', 'Passed: explicit synthetic visibility and snapshot-consistent filtered counts');
}
main().catch(error => {
  sanadLog.error('job-reader-filter-test', 'Suite failed', { frames: error instanceof Error ? error.stack?.split('\n').filter(line => /^\s+at /.test(line)) : [] });
  process.exitCode = 1;
});
