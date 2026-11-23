import './sanad-test-guard';
import assert from 'node:assert/strict';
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
  console.log('✓ allocation cron bearer guard and runtime-off zero-Firestore paths');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
