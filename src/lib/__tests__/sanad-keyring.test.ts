import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { apifyTokens, jsearchCaps, jsearchKeys, keyId, parseKeyList } from '../sanad/sources/keyring';
import { DEFAULT_CAPS } from '../sanad/budget/ledger';
import { isStaffTester, staffTesterSummary } from '../sanad/dogfood';

assert.deepEqual(parseKeyList(), []);
assert.deepEqual(parseKeyList(' a,b\n c\t a, ,b ', ' d '), ['a', 'b', 'c', 'd']);
assert.deepEqual(parseKeyList('a,b', ' a '), ['a', 'b']);
assert.deepEqual(parseKeyList(undefined, ' legacy '), ['legacy']);
assert.deepEqual(parseKeyList(' , \n', ' '), []);
assert.deepEqual(jsearchKeys({ JSEARCH_API_KEYS: 'a,b', JSEARCH_API_KEY: 'b' }), ['a', 'b']);
assert.deepEqual(apifyTokens({ SANAD_APIFY_TOKENS: 'a,b', SANAD_APIFY_TOKEN: 'c' }), ['a', 'b', 'c']);
const secret = 'synthetic-private-credential';
assert.equal(keyId(secret), `k_${createHash('sha256').update(secret).digest('hex').slice(0, 10)}`);
assert.equal(keyId(secret), keyId(secret));
assert.match(keyId(secret), /^k_[a-f0-9]{10}$/);
assert(!keyId(secret).includes(secret));
assert.notEqual(keyId(secret), keyId('different'));
assert.deepEqual(jsearchCaps({}, []), { ...DEFAULT_CAPS.jsearch, providerCaps: {} });
assert.deepEqual(jsearchCaps({}, ['a', 'b']), { ...DEFAULT_CAPS.jsearch, total: 400,
  providerCaps: { [keyId('a')]: 200, [keyId('b')]: 200 } });
assert.deepEqual(jsearchCaps({ SANAD_JSEARCH_MONTHLY_CAP: '12' }, ['a', 'b']), {
  ...DEFAULT_CAPS.jsearch, total: 24, providerCaps: { [keyId('a')]: 12, [keyId('b')]: 12 },
});
assert.equal(jsearchCaps({ SANAD_JSEARCH_MONTHLY_CAP: '0' }, ['a']).total, 0);
for (const cap of ['NaN', 'bad', '-1', '1.5', 'Infinity']) {
  assert.equal(jsearchCaps({ SANAD_JSEARCH_MONTHLY_CAP: cap }, ['a', 'b']).total, 400);
}
const phone = '201000000001', lid = '987654321012345';
const env = { SANAD_LIVE_DELIVERY: ' TRUE ', SANAD_STAFF_TESTER_IDS: `+${phone}, ${lid}@lid, ${phone}` };
assert.deepEqual(staffTesterSummary(env), { count: 2 });
assert(isStaffTester({ clientPhone: phone }, env));
assert(isStaffTester({ clientLid: `${lid}@lid` }, env));
assert(!isStaffTester({ clientPhone: phone }, { ...env, SANAD_LIVE_DELIVERY: 'false' }));
assert(!isStaffTester({ clientPhone: '201999999999' }, env));
assert(isStaffTester({ clientPhone: phone }, { SANAD_DOGFOOD_IDS: phone }));
console.log('✓ key parsing, opaque ids, scaled caps and staff tester aliases/switch');
