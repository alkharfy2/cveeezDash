import './sanad-test-guard';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { GET } from '../../app/api/cron/sanad-purge/route';
import { sanadLog } from '../sanad/redact';

async function main(): Promise<void> {
  const keys = ['CRON_SECRET', 'SANAD_ENABLED', 'SANAD_KILL', 'SANAD_R2_BUCKET'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const request = (token?: string) => new NextRequest('http://localhost/api/cron/sanad-purge', {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  try {
    process.env.CRON_SECRET = 'purge-test-secret';
    // The storage gate prevents every real-service call while proving the disabled/kill gate is gone.
    process.env.SANAD_R2_BUCKET = '';
    for (const [enabled, killed] of [['false', 'false'], ['true', 'true']] as const) {
      process.env.SANAD_ENABLED = enabled; process.env.SANAD_KILL = killed;
      for (const token of [undefined, 'wrong']) assert.equal((await GET(request(token))).status, 401);
      const response = await GET(request('purge-test-secret'));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, skipped: 'storage_unconfigured' });
    }
    delete process.env.CRON_SECRET;
    assert.equal((await GET(request('purge-test-secret'))).status, 401);
    sanadLog.info('test', 'F12 purge authentication and storage gate survive disabled and killed runtime switches');
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  }
}
main().catch(error => { sanadLog.error('test', 'Purge route regression failed', error); process.exitCode = 1; });
