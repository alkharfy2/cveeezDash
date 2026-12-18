import assert from 'node:assert/strict';
import { extractGatewayQuote, providerMessageKey } from '../gateway/quote';

assert.equal(providerMessageKey('ABC_123'), 'ABC_123');
assert.equal(providerMessageKey('true_20123@c.us_ABC_123'), 'ABC_123');
assert.equal(providerMessageKey('false_456@lid_XYZ'), 'XYZ');

const me = { id: '+20 123@c.us', lid: '456@lid' };
// The serialized direction takes precedence over the participant.
assert.deepEqual(extractGatewayQuote({ id: 'true_789@c.us_ABC', participant: '789@c.us', body: '  hello  ' }, me), {
  replyToKey: 'ABC', replyToPreview: 'hello', replyToDirection: 'outbound',
});
assert.deepEqual(extractGatewayQuote({ id: 'false_789@lid_XYZ', participant: me.lid, body: '  ' }, me), {
  replyToKey: 'XYZ', replyToDirection: 'inbound',
});
for (const participant of ['20123@s.whatsapp.net', '456@lid']) {
  assert.deepEqual(extractGatewayQuote({ id: 'ABC', participant }, me), {
    replyToKey: 'ABC', replyToDirection: 'outbound',
  });
}
assert.deepEqual(extractGatewayQuote({ id: 'ABC', participant: '789@c.us', body: '' }, me), {
  replyToKey: 'ABC', replyToDirection: 'inbound',
});
assert.deepEqual(extractGatewayQuote({ id: 'ABC' }), { replyToKey: 'ABC' });
assert.deepEqual(extractGatewayQuote({ id: 'ABC', body: '  ' + 'x'.repeat(205) }), {
  replyToKey: 'ABC', replyToPreview: 'x'.repeat(200),
});
for (const invalid of [null, undefined, 'ABC', 42, {}, { body: 'text' }, { id: 123 }, { id: '' }, { id: ' ' }]) {
  assert.equal(extractGatewayQuote(invalid), null);
}
console.log('✓ gateway quotes: serialized and bare keys, direction, bounded previews, invalid payloads');
