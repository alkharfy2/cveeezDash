import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { DEFAULT_SANAD_PLANS, readSanadPlansWithStatus } from '../sanad/plans/config';
import { buildFunnelServices } from '../sanad/funnel/services';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { DEFAULT_CAPS, EMPTY_LEDGER, evaluateReserve } from '../sanad/budget/ledger';

async function main() {
  let stored: unknown;
  let configReads = 0;
  const records = new Map<string, Record<string, unknown>>();
  let budgetReads = 0;
  const snapshot = (path: string) => {
    if (path.startsWith('sanad_budget/')) budgetReads++;
    return { exists: records.has(path), data: () => records.get(path) };
  };
  interface FakeRef { path: string; get(): Promise<ReturnType<typeof snapshot>>; collection(name: string): { doc(id: string): FakeRef } }
  const ref = (path: string): FakeRef => ({ path, get: async () => snapshot(path),
    collection: (name: string) => ({ doc: (id: string) => ref(`${path}/${name}/${id}`) }) });
  const db = {
    doc(path: string) {
      if (path === 'sanad_config/plans') return { get: async () => {
        configReads++; return { exists: stored !== undefined, data: () => stored };
      } };
      return ref(path);
    },
    collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }),
    async runTransaction(work: (tx: unknown) => Promise<unknown>) {
      return work({ get: async (r: { path: string }) => snapshot(r.path),
        create: (r: { path: string }, data: Record<string, unknown>) => records.set(r.path, data),
        update: (r: { path: string }, data: Record<string, unknown>) => records.set(r.path, { ...records.get(r.path), ...data }),
        set: (r: { path: string }, data: Record<string, unknown>) => records.set(r.path, data),
      });
    },
  } as unknown as Firestore;

  // Only missing config gets sellable defaults; invalid existing config blocks sales (D4-08).
  assert.deepEqual(await readSanadPlansWithStatus(db), { valid: true, defaultsUsed: true, config: DEFAULT_SANAD_PLANS });
  const blockedConfig = { ...DEFAULT_SANAD_PLANS, plans: DEFAULT_SANAD_PLANS.plans.map(plan => ({ ...plan, active: false })) };
  stored = { ...DEFAULT_SANAD_PLANS, freePreview: { maxExtractionAttempts: -1 } };
  assert.deepEqual(await readSanadPlansWithStatus(db), { valid: false, defaultsUsed: false, config: blockedConfig });

  // Broken pricing still supplies safe free-preview limits through the real funnel services.
  stored = { ...DEFAULT_SANAD_PLANS, plans: 'invalid' };
  assert.deepEqual(await readSanadPlansWithStatus(db), { valid: false, defaultsUsed: false, config: blockedConfig });
  const fallback = buildFunnelServices({ db, env: { NODE_ENV: 'test' }, nowMs: Date.parse('2026-11-22'),
    convId: 'conversation_fallback_1234', numberHash: 'number_fallback_123456', subjectId: 'subject_test',
    blobStore: memoryBlobStore(), moderatorActive: async () => true, search: null });
  assert.equal(await fallback.priceTextAr('engineering'), null, 'invalid config offers no sellable defaults');
  assert.deepEqual(await fallback.claimExtraction({ replacement: false }), { ok: true });
  assert.deepEqual(await fallback.claimExtraction({ replacement: true }), { ok: true });
  assert.deepEqual(await fallback.claimExtraction({ replacement: false }), { ok: false, reason: 'attempts' });
  const config = structuredClone(DEFAULT_SANAD_PLANS);
  config.freePreview = { maxExtractionAttempts: 4, maxReplacementUploads: 2,
    llmMonthlyMicroUsd: 0, jsearchMonthlyRequests: 0 };
  stored = config;
  assert.deepEqual(await readSanadPlansWithStatus(db), { valid: true, defaultsUsed: false, config });
  configReads = 0;
  const services = buildFunnelServices({ db, env: { NODE_ENV: 'test' }, nowMs: Date.parse('2026-11-22'),
    convId: 'conversation_test_1234', numberHash: 'number_test_123456', subjectId: 'subject_test',
    blobStore: memoryBlobStore(), moderatorActive: async () => true, search: null });
  assert.equal(configReads, 0, 'config is lazy');
  // Configured attempts and replacements exceed the old hardcoded 2/1 ceilings.
  assert.deepEqual(await services.claimExtraction({ replacement: false }), { ok: true });
  assert.deepEqual(await services.claimExtraction({ replacement: true }), { ok: true });
  assert.deepEqual(await services.claimExtraction({ replacement: true }), { ok: true });
  assert.deepEqual(await services.claimExtraction({ replacement: true }), { ok: false, reason: 'replacements' });
  assert.deepEqual(await services.claimExtraction({ replacement: false }), { ok: true });
  assert.deepEqual(await services.claimExtraction({ replacement: false }), { ok: false, reason: 'attempts' });
  await Promise.all([services.priceTextAr('engineering'), services.priceTextAr('accounting')]);
  assert.equal(configReads, 1, 'claims and prices share a single config read');

  // Lowering a ceiling applies to existing usage on the next turn, without resetting it.
  config.freePreview.maxExtractionAttempts = 1;
  const next = buildFunnelServices({ db, env: { NODE_ENV: 'test' }, nowMs: Date.parse('2026-11-22'),
    convId: 'conversation_test_1234', numberHash: 'number_test_123456', subjectId: 'subject_test',
    blobStore: memoryBlobStore(), moderatorActive: async () => true, search: null });
  assert.deepEqual(await next.claimExtraction({ replacement: false }), { ok: false, reason: 'attempts' });
  config.freePreview.maxReplacementUploads = 0;
  const disabledReplacement = buildFunnelServices({ db, env: { NODE_ENV: 'test' }, nowMs: Date.parse('2026-11-22'),
    convId: 'conversation_test_5678', numberHash: 'number_test_567890', subjectId: 'subject_test',
    blobStore: memoryBlobStore(), moderatorActive: async () => true, search: null });
  assert.deepEqual(await disabledReplacement.claimExtraction({ replacement: true }), { ok: false, reason: 'replacements' });

  // The real funnel provider factory receives the configured zero monthly LLM pool.
  // A fake fetch fails if budgeting accidentally lets a provider invocation through.
  const zeroBudget = buildFunnelServices({ db,
    env: { NODE_ENV: 'test', SANAD_ANTHROPIC_API_KEY: 'preview-test-fake-key' },
    nowMs: Date.parse('2026-11-22'), convId: 'conversation_test_1234', numberHash: 'number_test_123456',
    subjectId: 'subject_test', blobStore: memoryBlobStore(), moderatorActive: async () => true, search: null });
  const oldFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = async () => { fetches++; throw new Error('unexpected provider call'); };
  try {
    assert.deepEqual(await zeroBudget.extractCv([{ kind: 'text', fileId: null, mimeType: null,
      text: 'سيرة ذاتية: محاسب تكاليف في مصنع النور، خبرة خمس سنين، ساكن في مدينة نصر',
      bytes: 0, pages: null, inboundId: 'test-inbound', atMs: 1 }], { pool: 'free', dataClass: 'customer' }),
    { ok: false, error: 'budget_exhausted' });
    assert.ok(budgetReads > 0, 'provider reached the budget ledger');
    assert.equal(fetches, 0, 'configured zero pool denies before any provider request');
  } finally { globalThis.fetch = oldFetch; }

  for (const [api, freePool] of [['llm', config.freePreview.llmMonthlyMicroUsd],
    ['jsearch', config.freePreview.jsearchMonthlyRequests]] as const) {
    const caps = { ...DEFAULT_CAPS[api], freePool };
    assert.equal(evaluateReserve(EMPTY_LEDGER, 1, 'free', caps).reason, 'free_pool_cap');
    assert.equal(evaluateReserve(EMPTY_LEDGER, 1, 'paid', caps).ok, true);
  }
  console.log('âœ“ preview config fallback, configured claims, shared reads and monthly pools');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
