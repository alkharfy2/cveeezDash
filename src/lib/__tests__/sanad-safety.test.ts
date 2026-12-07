import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { safetyAdminView } from '../sanad/safety/admin';

// Empty customer lists isolate the admin's switch display from customer presentation.
const query = {
  where: () => query, select: () => query, limit: () => query,
  get: async () => ({ docs: [], size: 0 }),
};
const db = {
  doc: () => ({ get: async () => ({ exists: true, data: () => ({ dryRun: false }) }) }),
  collection: () => query,
} as unknown as Firestore;
const env = { NODE_ENV: 'production', SANAD_ENABLED: 'true', SANAD_DRY_RUN: 'false' };

async function main() {
  const off = await safetyAdminView(db, env);
  assert.deepEqual(off.conditions, {
    enabled: true, production: true, envDryRunOff: true, docDryRunOff: true,
    liveDelivery: false, envKill: false, docKill: false,
  });
  for (const [value, expected] of [['true', true], [' TRUE ', true], ['1', false], ['yes', false], ['', false]] as const) {
    const view = await safetyAdminView(db, { ...env, SANAD_LIVE_DELIVERY: value });
    assert.equal(view.conditions.liveDelivery, expected);
    assert.deepEqual(view.runtime, off.runtime, 'live delivery does not override runtime switches');
  }
  const dry = await safetyAdminView(db, { ...env, SANAD_DRY_RUN: 'true', SANAD_LIVE_DELIVERY: 'true' });
  assert.equal(dry.conditions.liveDelivery, true);
  assert.equal(dry.runtime.dryRun, true);
  console.log('✓ safety view exposes the default-OFF live delivery switch independently of runtime dry mode');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
