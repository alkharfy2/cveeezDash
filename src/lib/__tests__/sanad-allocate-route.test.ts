import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { cairoAt, DEFAULT_ALLOC_CONFIG, digestYmdFor } from '../sanad/alloc/config';
import { NextRequest } from 'next/server';
import { GET, POST } from '../../app/api/cron/sanad-allocate/route';
import { getAdminDb } from '../firebase-admin';

async function main() {
  const request = (token = 'allocate-test') => new NextRequest('http://localhost/api/cron/sanad-allocate', {
    headers: { authorization: `Bearer ${token}` },
  });
  delete process.env.CRON_SECRET;
  assert.equal((await GET(request())).status, 401);
  process.env.CRON_SECRET = '  ';
  assert.equal((await POST(request())).status, 401);
  process.env.CRON_SECRET = 'allocate-test';
  assert.equal((await GET(request('wrong'))).status, 401);
  assert.equal((await GET(new NextRequest('http://localhost/api/cron/sanad-allocate'))).status, 401);
  // Exactly as the subscriptions suite: Firebase is uninitialised and throws on access.
  for (const [enabled, killed] of [['false', 'false'], ['true', 'true']] as const) {
    process.env.SANAD_ENABLED = enabled; process.env.SANAD_KILL = killed;
    for (const handler of [GET, POST]) {
      const response = await handler(request());
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { skipped: 'disabled' });
    }
  }
  assert.throws(() => getAdminDb(), 'no Firebase initialisation on runtime-off paths');
  // Stage 2 #8: an owner holiday replacement controls both the cron window and run inputs.
  const require = createRequire(resolve('package.json')), saved = new Map<string, NodeModule | undefined>();
  const replace = (file: string, exports: Record<string, unknown>) => {
    const path = require.resolve(resolve(file)); saved.set(path, require.cache[path]);
    require.cache[path] = { id: path, filename: path, loaded: true, exports } as NodeModule;
  };
  let holidayReads = 0, time = cairoAt('2027-01-25', '10:00');
  const config = { ...DEFAULT_ALLOC_CONFIG, enabled: true }, holidays = new Set(['2027-01-28']);
  const db = { doc: (path: string) => ({ get: async () => {
    if (path === 'sanad_config/holidays') { holidayReads++; return { data: () => ({ dates: [...holidays] }) }; }
    assert.equal(path, 'sanad_config/alloc'); return { exists: true, data: () => config };
  } }) } as unknown as Firestore;
  const calls: Parameters<typeof import('../sanad/alloc/run').runAllocation>[1][] = [];
  replace('src/lib/firebase-admin.ts', { getAdminDb: () => db });
  replace('src/lib/api-auth.ts', { requireOperator: async () => ({ uid: 'admin', role: 'admin' }) });
  process.env.SANAD_ENABLED = 'true'; process.env.SANAD_KILL = 'false';
  const runtime = () => ({ enabled: true, killed: false, dryRun: true });
  replace('src/lib/sanad/config.ts', { resolveSanadRuntime: runtime, getSanadRuntime: async () => runtime() });
  replace('src/lib/sanad/alloc/ledger.ts', { sweepAllocations: async () => ({ flaggedReview: 0, released: {} }) });
  replace('src/lib/sanad/alloc/run.ts', { runAllocation: async (_db: Firestore, opts: typeof calls[number]) => {
    assert.equal(_db, db); calls.push(opts);
    return { mode: opts.mode, digestYmd: digestYmdFor(opts.nowMs, config, opts.holidays), status: 'complete' };
  } });
  for (const file of ['src/app/api/cron/sanad-allocate/route.ts', 'src/app/api/sanad/allocations/route.ts']) {
    const path = require.resolve(resolve(file)); saved.set(path, require.cache[path]); delete require.cache[path];
  }
  const now = Date.now; Date.now = () => time;
  try {
    const cron = require(resolve('src/app/api/cron/sanad-allocate/route.ts')) as typeof import('../../app/api/cron/sanad-allocate/route');
    const admin = require(resolve('src/app/api/sanad/allocations/route.ts')) as typeof import('../../app/api/sanad/allocations/route');
    const working = await cron.GET(request());
    assert.equal(working.status, 200); assert.equal((await working.json()).run.digestYmd, '2027-01-25');
    assert.equal(calls.length, 1); assert.deepEqual(calls[0].holidays, holidays); assert.equal(holidayReads, 1);
    time = cairoAt('2027-01-28', '10:00');
    assert.equal((await (await cron.GET(request())).json()).run, null, 'newly configured holiday skips allocation');
    assert.equal(calls.length, 1); assert.equal(holidayReads, 2);
    for (const action of ['plan', 'run']) {
      const response = await admin.POST(new NextRequest('http://localhost/api/sanad/allocations', {
        method: 'POST', body: JSON.stringify({ action }), headers: { 'content-type': 'application/json' },
      }));
      assert.equal(response.status, 200); assert.equal((await response.json()).digestYmd, '2027-01-31');
      assert.deepEqual(calls.at(-1)!.holidays, holidays);
    }
    assert.equal(holidayReads, 4, 'one calendar read per allocation entry point');
  } finally {
    Date.now = now;
    for (const [path, previous] of saved) { if (previous) require.cache[path] = previous; else delete require.cache[path]; }
  }
  console.log('✓ allocation cron bearer guard and runtime-off zero-Firestore paths');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
