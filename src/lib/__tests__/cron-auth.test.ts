import './sanad-test-guard';
import assert from 'node:assert/strict';
import { isCronAuthorized } from '../server/cron-auth';
import * as cronAuth from '../server/cron-auth';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { NextResponse } from 'next/server';

assert.equal(isCronAuthorized(null, 'secret'), false);
assert.equal(isCronAuthorized(undefined, 'secret'), false);
assert.equal(isCronAuthorized('Bearer secret', undefined), false);
console.log('✓ missing header or secret is rejected');

assert.equal(isCronAuthorized('', 'secret'), false);
assert.equal(isCronAuthorized(' \t ', 'secret'), false);
assert.equal(isCronAuthorized('Bearer secret', ''), false);
assert.equal(isCronAuthorized('Bearer secret', ' \t '), false);
console.log('✓ blank header or secret is rejected');

assert.equal(isCronAuthorized('Bearer wrong!', 'secret'), false);
assert.equal(isCronAuthorized('bearer secret', 'secret'), false);
console.log('✓ wrong credentials and bearer casing are rejected');

assert.equal(isCronAuthorized('Bearer short', 'secret'), false);
assert.equal(isCronAuthorized('Bearer longer-secret', 'secret'), false);
assert.equal(isCronAuthorized('Bearer é', 'a'), false);
console.log('✓ different byte lengths are rejected, including equal character lengths');

assert.equal(isCronAuthorized('Bearer secret', 'secret'), true);
assert.equal(isCronAuthorized(' \tBearer secret\r\n ', ' \tsecret\r\n '), true);
assert.equal(isCronAuthorized('Bearer سر', 'سر'), true);
console.log('✓ valid credentials are accepted with existing trimming behavior');

async function internalSecretGuards() {
  // Use a private environment and fake Firebase; never load credentials or contact Auth.
  const env: Record<string, string | undefined> = {};
  let tokenChecks = 0;
  const mocks: Record<string, unknown> = {
    'next/server': { NextResponse },
    '@/lib/server/cron-auth': cronAuth,
    '@/lib/access/guard': { createCapabilityGuard: () => undefined },
    '@/lib/firebase-admin': { getAdminAuth: () => ({ verifyIdToken: async () => {
      tokenChecks++;
      throw new Error('invalid fake token');
    } }), getAdminDb: () => assert.fail('secret guards must not access Firestore') },
    '@/lib/firestore-errors': {},
  };
  const guards = {} as Pick<typeof import('../api-auth'), 'requireOperatorOrSecret' | 'requireTaskActorOrSecret'>;
  const compiled = ts.transpileModule(readFileSync('src/lib/api-auth.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(compiled, { exports: guards, process: { env }, Buffer, Date, require: (id: string) => {
    assert(id in mocks, `unexpected auth dependency: ${id}`); return mocks[id];
  } });
  const request = (headers: Record<string, string> = {}) => new Request('http://localhost/api/internal', { headers });
  for (const guard of [guards.requireOperatorOrSecret,
    (req: Request) => guards.requireTaskActorOrSecret(req, 'fake-task')]) {
    delete env.INTERNAL_API_SECRET; delete env.CRON_SECRET;
    assert.equal((await guard(request()) as NextResponse).status, 401);
    assert.equal((await guard(request({ 'x-internal-auth': 'not-configured' })) as NextResponse).status, 401);
    env.INTERNAL_API_SECRET = ' internal-one\r\n'; env.CRON_SECRET = 'cron-one';
    for (const secret of ['internal-one', 'cron-one']) {
      const credentialHeaders: Record<string, string>[] = [{ 'x-internal-auth': secret }, { authorization: `Bearer ${secret}` }];
      for (const headers of credentialHeaders) {
        const before = tokenChecks;
        const result = await guard(request(headers));
        assert(!(result instanceof NextResponse)); assert.equal(result.uid, 'system');
        assert.equal(tokenChecks, before, 'valid secret bypasses token verification');
      }
    }
    assert.equal((await guard(request({ 'x-internal-auth': 'wrong' })) as NextResponse).status, 401);
    assert.equal((await guard(request({ 'x-internal-auth': 'wrong', authorization: 'Bearer internal-one' })) as NextResponse).status, 401,
      'nonempty x-internal-auth takes precedence over bearer');
    env.INTERNAL_API_SECRET = 'internal-two'; env.CRON_SECRET = 'cron-two';
    for (const oldSecret of ['internal-one', 'cron-one']) {
      assert.equal((await guard(request({ 'x-internal-auth': oldSecret })) as NextResponse).status, 401);
    }
    for (const secret of ['internal-two', 'cron-two']) {
      const result = await guard(request({ authorization: `Bearer ${secret}` }));
      assert(!(result instanceof NextResponse)); assert.equal(result.uid, 'system');
    }
    env.INTERNAL_API_SECRET = '  '; delete env.CRON_SECRET;
    assert.equal((await guard(request()) as NextResponse).status, 401);
  }
  console.log('✓ both internal guards reject missing/mismatched secrets, accept both headers/secrets and preserve header precedence');
  console.log('✓ both internal guards read secret rotation at call time and fail closed when cleared');
}
internalSecretGuards().catch(error => { console.error(error); process.exitCode = 1; });
