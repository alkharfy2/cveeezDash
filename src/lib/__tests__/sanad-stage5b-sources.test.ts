import './sanad-test-guard';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { NextRequest } from 'next/server';
import { SupplyMemory } from './sanad-supply-memory';

async function main() {
  // Indeed came back in another form by the owner's decision (#162): no flag turns it on, only its key in the server's environment.
  for (const path of ['src/lib/sanad/sources/linkedin.ts',
    'src/lib/sanad/jobs/collect-boards.ts', 'src/lib/sanad/jobs/run-boards.ts', 'src/app/api/cron/sanad-boards-refresh/route.ts'])
    assert(!existsSync(path), `removed integration must be absent: ${path}`);
  const require = createRequire(resolve('package.json')), saved = new Map<string, NodeModule | undefined>();
  const replace = (file: string, exports: object) => {
    const path = require.resolve(resolve(file)); saved.set(path, require.cache[path]);
    require.cache[path] = { id: path, filename: path, loaded: true, exports: { __esModule: true, ...exports } } as NodeModule;
  };
  const mem = new SupplyMemory(), env = { ...process.env }, oldFetch = globalThis.fetch;
  // Stored flags and old deployment environment must never re-enable a removed collector.
  process.env.SANAD_LINKEDIN_ENABLED = 'true'; process.env.SANAD_INDEED_ENABLED = 'true';
  mem.seed('sanad_config/runtime', { linkedinEnabled: true, indeedEnabled: true });
  for (const [n, source] of ['linkedin', 'indeed', 'unknown_legacy_source'].entries())
    mem.seed(`sanad_postings/synthetic_${n}`, { source, title: 'Synthetic job', disposition: 'kit', lastSeenMs: n });
  globalThis.fetch = async () => assert.fail('removed sources must never issue a request');
  replace('src/lib/api-auth.ts', { requireOperator: async () => ({ role: 'admin' }) });
  replace('src/lib/access/capabilities.ts', { can: () => true });
  replace('src/lib/firebase-admin.ts', { getAdminDb: () => mem.db });
  replace('src/lib/sanad/jobs/report.ts', { buildSupplyReport: async () => ({}) });
  replace('src/lib/sanad/jobs/run-apify.ts', { readApifySupplyStatus: async () => ({ enabled: false }) });
  replace('src/lib/sanad/jobs/run-tanqeeb.ts', { readTanqeebSupplyStatus: async () => ({ enabled: false }) });
  replace('src/lib/sanad/jobs/run-telegram-ocr.ts', { readTelegramOcrSupplyStatus: async () => ({ enabled: false }) });
  try {
    const collect = require(resolve('src/app/api/sanad/collect-now/route.ts')) as typeof import('../../app/api/sanad/collect-now/route');
    const response = await collect.POST(new NextRequest('http://localhost/api/sanad/collect-now?source=boards', { method: 'POST' }));
    assert.equal(response.status, 400); assert.equal((await response.json()).error, 'unsupported_source');
    const report = require(resolve('src/app/api/sanad/supply-report/route.ts')) as typeof import('../../app/api/sanad/supply-report/route');
    const result = await report.GET(new NextRequest('http://localhost/api/sanad/supply-report'));
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.deepEqual(body.postings.map((p: { source: string }) => p.source).sort(), ['indeed', 'linkedin', 'unknown_legacy_source']);
    assert.equal(body.boards, undefined); assert.equal(mem.docs.size, 4, 'legacy data and flags remain stored');
  } finally {
    globalThis.fetch = oldFetch;
    delete process.env.SANAD_LINKEDIN_ENABLED; delete process.env.SANAD_INDEED_ENABLED;
    Object.assign(process.env, env);
    for (const [path, module] of saved) { if (module) require.cache[path] = module; else delete require.cache[path]; }
  }
  console.log('PASS removed collectors cannot run; legacy source documents remain readable');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
