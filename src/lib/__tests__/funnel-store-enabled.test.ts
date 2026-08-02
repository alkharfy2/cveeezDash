/**
 * Regression tests for the one field in the funnel that must never move by
 * accident: `enabled`.
 *
 * Run: npx tsx src/lib/__tests__/funnel-store-enabled.test.ts
 * (Project has no test runner configured; these are assertion-based scripts.)
 *
 * Found in adversarial review: `saveFlow` wrote whatever `enabled` was in the
 * payload, which meant
 *   (a) the AI flow-editor could switch the funnel ON — it forces `id` and
 *       `version` back to the originals but nothing pinned this, and
 *   (b) publishing a flow with enabled:true bypassed the PATCH handler that
 *       stamps the rollout cutoff, so the gate skipped every conversation as
 *       "pre-existing" while the settings page showed a healthy green switch.
 *
 * `enabled` is now owned solely by setFlowEnabled. Firestore is stubbed so the
 * transaction path runs without a live database.
 */

import assert from 'node:assert';
import Module from 'node:module';

interface StoredFlow { enabled?: boolean; version?: number; steps?: unknown[] }
let stored: StoredFlow | null = null;
let written: Record<string, unknown> | null = null;

/**
 * Read `written` through a function. `written` is only ever assigned inside the
 * Firestore stub's closure, which TypeScript's control-flow analysis cannot
 * see — so after the `written = null` reset it narrows the variable to `null`
 * and every later `lastWritten()?.enabled` becomes a `never` access.
 */
function lastWritten(): Record<string, unknown> | null {
  return written;
}

const originalLoad = (Module as unknown as { _load: (...a: unknown[]) => unknown })._load;
(Module as unknown as { _load: (...a: unknown[]) => unknown })._load = function (
  this: unknown,
  request: string,
  ...rest: unknown[]
) {
  if (request.includes('firebase-admin')) {
    // getFlow() reads `{ ...snap.data(), id: snap.id }`, and the versions
    // subcollection is queried during pruning — the stub has to model both or
    // the tests fail on the fake rather than on the code.
    const docRef = {
      id: 'main',
      collection: () => ({ doc: () => docRef, get: async () => ({ docs: [], empty: true }) }),
      get: async () => ({ exists: !!stored, data: () => stored, id: 'main' }),
    };
    return {
      getAdminDb: () => ({
        collection: () => ({ doc: () => docRef }),
        batch: () => ({ delete: () => undefined, commit: async () => undefined }),
        runTransaction: async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            get: async () => ({ exists: !!stored, data: () => stored, id: 'main' }),
            set: (_ref: unknown, data: Record<string, unknown>) => { written = data; },
          }),
      }),
    };
  }
  return originalLoad.call(this, request, ...rest);
} as typeof originalLoad;

const store = require('../funnel/store') as typeof import('../funnel/store');
const { DEFAULT_FLOW } = require('../funnel/default-flow') as typeof import('../funnel/default-flow');

let passed = 0;
function test(name: string, fn: () => Promise<void>) {
  return fn()
    .then(() => { passed++; console.log(`  ✅ ${name}`); })
    .catch((e) => {
      console.error(`  ❌ ${name}`);
      console.error(`     ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    });
}

const META = { uid: 'u1', name: 'Admin' };

async function main() {
  console.log('\n── `enabled` is not writable through a content edit ──');

  await test('publishing an enabled:true flow over a disabled one does NOT enable it', async () => {
    stored = { ...DEFAULT_FLOW, enabled: false, version: 3 } as StoredFlow;
    written = null;
    const r = await store.saveFlow(
      { ...DEFAULT_FLOW, enabled: true, version: 3 },
      { ...META, baseVersion: 3 },
    );
    assert.equal(r.ok, true, JSON.stringify(r.issues));
    assert.equal(lastWritten()?.enabled, false, 'a content publish must not flip the switch');
  });

  await test('publishing an enabled:false flow over an enabled one does NOT disable it', async () => {
    // The same rule in reverse: a stale editor tab must not silently switch the
    // funnel off for everyone mid-edit.
    stored = { ...DEFAULT_FLOW, enabled: true, version: 5 } as StoredFlow;
    written = null;
    const r = await store.saveFlow(
      { ...DEFAULT_FLOW, enabled: false, version: 5 },
      { ...META, baseVersion: 5 },
    );
    assert.equal(r.ok, true, JSON.stringify(r.issues));
    assert.equal(lastWritten()?.enabled, true);
  });

  await test('setFlowEnabled IS allowed to move it', async () => {
    stored = { ...DEFAULT_FLOW, enabled: false, version: 2 } as StoredFlow;
    written = null;
    const r = await store.setFlowEnabled(DEFAULT_FLOW.id, true, META);
    assert.equal(r.ok, true, JSON.stringify(r.issues));
    assert.equal(lastWritten()?.enabled, true);
  });

  await test('setFlowEnabled can turn it off again', async () => {
    stored = { ...DEFAULT_FLOW, enabled: true, version: 7 } as StoredFlow;
    written = null;
    const r = await store.setFlowEnabled(DEFAULT_FLOW.id, false, META);
    assert.equal(r.ok, true, JSON.stringify(r.issues));
    assert.equal(lastWritten()?.enabled, false);
  });

  await test('a rollback restores CONTENT without touching the switch', async () => {
    // Reverting a bad edit must not also turn the funnel on or off — those are
    // separate decisions and conflating them surprises people mid-incident.
    stored = { ...DEFAULT_FLOW, enabled: true, version: 9 } as StoredFlow;
    written = null;
    const r = await store.saveFlow(
      { ...DEFAULT_FLOW, enabled: false, version: 0 },
      { ...META, note: 'رجوع للنسخة 4' },
    );
    assert.equal(r.ok, true, JSON.stringify(r.issues));
    assert.equal(lastWritten()?.enabled, true, 'rollback must preserve the live on/off state');
  });

  await test('seeding into an empty collection stays disabled', async () => {
    stored = null;
    written = null;
    const r = await store.saveFlow({ ...DEFAULT_FLOW, enabled: true }, META);
    assert.equal(r.ok, true, JSON.stringify(r.issues));
    assert.equal(lastWritten()?.enabled, false, 'a brand-new flow must never arrive switched on');
  });

  console.log('\n── optimistic concurrency still works ──');

  await test('a stale baseVersion is rejected instead of overwriting', async () => {
    stored = { ...DEFAULT_FLOW, enabled: false, version: 10 } as StoredFlow;
    written = null;
    const r = await store.saveFlow({ ...DEFAULT_FLOW, version: 10 }, { ...META, baseVersion: 8 });
    assert.equal(r.ok, false);
    assert.equal(r.conflict?.currentVersion, 10);
    assert.equal(lastWritten(), null, 'nothing may be written on a conflict');
  });

  console.log(`\n${passed} assertions passed.\n`);
}

void main();
