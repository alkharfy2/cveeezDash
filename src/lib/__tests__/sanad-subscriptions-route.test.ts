import './sanad-test-guard';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { GET, POST } from '../../app/api/cron/sanad-subscriptions/route';
import { getAdminDb } from '../firebase-admin';

async function main() {
  const request = (token = 'tick-test') => new NextRequest('http://localhost/api/cron/sanad-subscriptions', {
    headers: { authorization: `Bearer ${token}` },
  });
  delete process.env.CRON_SECRET;
  assert.equal((await GET(request())).status, 401);
  process.env.CRON_SECRET = '   ';
  assert.equal((await POST(request())).status, 401);
  process.env.CRON_SECRET = 'tick-test';
  assert.equal((await GET(request('wrong'))).status, 401);
  // No Firebase app/credentials are initialised: any attempted read fails under the network guard.
  for (const [enabled, killed] of [['false', 'false'], ['true', 'true']] as const) {
    process.env.SANAD_ENABLED = enabled; process.env.SANAD_KILL = killed;
    for (const handler of [GET, POST]) {
      const result = await handler(request());
      assert.equal(result.status, 200);
      assert.deepEqual(await result.json(), { activations: { done: 0, abandoned: 0, pending: 0 },
        subscriptions: { expired: 0, extended: 0, turns: 0 } });
    }
  }
  assert.throws(() => getAdminDb(), 'Firebase remains uninitialised on inert paths');
  console.log('✓ Subscription cron requires a nonempty secret and stays inert without Firebase access');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
