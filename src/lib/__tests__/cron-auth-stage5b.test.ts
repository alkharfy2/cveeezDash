import './sanad-test-guard';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { readFileSync, readdirSync } from 'node:fs';
import * as cronAuth from '../server/cron-auth';
import { loadStage5bRoute } from './stage5b-route-fixture';

async function main() {
  const routes = ['ai-distribution', 'airtable-reconcile', 'attendance-auto-checkout', 'attendance-monthly',
    'attendance-summary', 'attendance-sweep', 'cross-sell', 'follow-up', 'gateway-campaign-tick',
    'gateway-history-sync', 'gateway-media-retry', 'gateway-quarantine', 'moderator-daily-rollup',
    'ownership-handoff', 'pattern-alerts', 'presence-sweep', 'process-scheduled', 'shift-checkin',
    'shift-escalation', 'sla-violations', 'smart-follow-up', 'task-due-soon', 'task-start-now'];
  for (const name of routes) {
    const env: Record<string, string | undefined> = {};
    let work = 0;
    const stop = () => { work++; throw new Error('synthetic authorized work boundary'); };
    const fake = new Proxy(stop, { get: (_target, key) => key === '__esModule' ? true : fake });
    const handlers = loadStage5bRoute(`src/app/api/cron/${name}/route.ts`, { '@/lib/server/cron-auth': cronAuth }, env, () => fake);
    for (const method of ['GET', 'POST']) {
      if (!handlers[method]) continue; // Test every supported method; do not add new route methods.
      for (const secret of [undefined, '', ' \t ', 'synthetic-cron-secret']) {
        if (secret === undefined) delete env.CRON_SECRET; else env.CRON_SECRET = secret;
        const before = work;
        const res = await handlers[method](new NextRequest(`http://localhost/api/cron/${name}`, {
          method, headers: { authorization: 'Bearer wrong' },
        }));
        assert.equal(res.status, 401, `${name} ${method} secret=${String(secret)}`);
        assert.equal(work, before, 'no downstream work before authorization');
      }
      env.CRON_SECRET = 'synthetic-cron-secret';
      try {
        const res = await handlers[method](new NextRequest(`http://localhost/api/cron/${name}`, {
          method, headers: { authorization: 'Bearer synthetic-cron-secret' },
        }));
        assert.notEqual(res.status, 401, `${name} ${method} correct secret reaches the handler`);
      } catch (error) {
        assert.equal((error as Error).message, 'synthetic authorized work boundary');
      }
    }
  }
  for (const name of readdirSync('src/app/api/cron')) {
    const path = `src/app/api/cron/${name}/route.ts`;
    let source: string;
    try { source = readFileSync(path, 'utf8'); } catch { continue; }
    assert(!/if\s*\(\s*(?:process\.env\.CRON_SECRET|cronSecret)\s*&&/.test(source), `fail-open pattern: ${path}`);
  }
  console.log(`PASS fail-closed authorization on ${routes.length} cron routes and every supported GET/POST`);
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
