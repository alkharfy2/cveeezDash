import assert from 'node:assert/strict';
import { NextResponse } from 'next/server';
import { createCapabilityGuard } from '../access/guard';
import { LEGACY_ROLES, CAPABILITIES, can, type AccessConfig } from '../access/capabilities';
let data: AccessConfig & { isActive?: boolean; name?: string } = { role: 'admin', name: 'Verified' };
let loaded = '';
let failToken = false;
let failLookup = false;
const guard = createCapabilityGuard({
  verifyToken: async token => { assert.equal(token, 'verified-token'); if (failToken) throw new Error('invalid'); return { uid: 'token-uid' }; },
  loadUser: async uid => { loaded = uid; return failLookup ? NextResponse.json({ error: 'quota' }, { status: 503 }) : data; },
});
const request = () => new Request('http://localhost/api?uid=spoofed', { headers: { authorization: 'Bearer verified-token' } });
async function main() {
  const missing = await guard(new Request('http://localhost/api'), 'ledger.view');
  assert.ok(missing instanceof NextResponse);
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get('x-auth-retryable'), '1');
  assert.equal(loaded, '');
  failToken = true;
  assert.equal((await guard(request(), 'ledger.view') as NextResponse).status, 401);
  failToken = false;
  for (const role of LEGACY_ROLES) for (const cap of CAPABILITIES) {
    data = { role };
    const result = await guard(request(), cap);
    assert.equal(result instanceof NextResponse ? result.status : 200, can(data, cap) ? 200 : 403, role + ':' + cap);
    if (!(result instanceof NextResponse)) assert.equal(result.uid, 'token-uid');
  }
  data = { role: 'moderator', grants: ['ledger.view'] };
  const granted = await guard(request(), 'ledger.view');
  assert.ok(!(granted instanceof NextResponse));
  assert.equal(granted.uid, 'token-uid');
  data.revokes = ['ledger.view'];
  assert.equal((await guard(request(), 'ledger.view') as NextResponse).status, 403);
  data = { role: 'admin', isActive: false };
  assert.equal((await guard(request(), 'ledger.view') as NextResponse).status, 403);
  failLookup = true;
  assert.equal((await guard(request(), 'ledger.view') as NextResponse).status, 503);
  console.log('✓ injected token auth, every legacy preset, grants/revokes, disabled accounts and lookup failure');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
