import './sanad-test-guard';
import assert from 'node:assert/strict';
import { isCronAuthorized } from '../server/cron-auth';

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
