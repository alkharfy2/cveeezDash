import assert from 'node:assert/strict';
import { extractAdContext } from '../gateway/ad-context';

// WEBJS engine: _data.ctwaContext
assert.deepEqual(extractAdContext({ id: 'x', body: 'السلام عليكم', _data: { notifyName: 'عميل', ctwaContext: {
  conversionSource: 'FB_Ads', sourceUrl: 'https://fb.me/abc', sourceId: '120245134397480484', sourceType: 'ad', title: 'سي في ATS بـ250', description: 'اطلب دلوقتي', mediaUrl: 'https://cdn/x.jpg', thumbnail: 'AAAA'.repeat(200),
} } }), {
  path: '_data.ctwaContext', title: 'سي في ATS بـ250', body: 'اطلب دلوقتي', sourceUrl: 'https://fb.me/abc', sourceId: '120245134397480484', sourceType: 'ad', mediaUrl: 'https://cdn/x.jpg', conversionSource: 'FB_Ads',
});

// NOWEB/GOWS engines: …contextInfo.externalAdReply, conversionSource on the contextInfo itself
const noweb = extractAdContext({ _data: { message: { extendedTextMessage: { text: 'hi', contextInfo: {
  conversionSource: 'FB_Ads', externalAdReply: { title: 'عرض', body: 'وصف', sourceUrl: 'https://fb.me/z', sourceId: '42', sourceType: 'ad', ctwaClid: 'clid-1' },
} } } } });
assert.equal(noweb?.path, '_data.message.extendedTextMessage.contextInfo.externalAdReply');
assert.equal(noweb?.conversionSource, 'FB_Ads');
assert.equal(noweb?.sourceId, '42');
assert.equal(noweb?.ctwaClid, 'clid-1');

// A reply quoting an older ad message is not a new click; a link preview without a tracking id is not an ad.
assert.equal(extractAdContext({ _data: { quotedMsg: { ctwaContext: { sourceId: '1', conversionSource: 'FB_Ads', title: 'قديم' } } } }), null);
assert.equal(extractAdContext({ _data: { message: { extendedTextMessage: { contextInfo: { quotedMessage: { extendedTextMessage: { contextInfo: { externalAdReply: { sourceId: '9', title: 'قديم' } } } } } } } } }), null);
assert.equal(extractAdContext({ _data: { message: { extendedTextMessage: { contextInfo: { externalAdReply: { title: 'مقال', sourceUrl: 'https://example.com' } } } } } }), null);
// Ordinary messages and empty containers → nothing (so nothing is written).
assert.equal(extractAdContext({ id: 'x', body: 'بكام السي في', _data: { notifyName: 'a', type: 'chat' } }), null);
assert.equal(extractAdContext({ _data: { ctwaContext: {} } }), null);
assert.equal(extractAdContext(null), null);
// A cyclic-looking deep payload is bounded.
const deep: Record<string, unknown> = {}; let cur = deep; for (let i = 0; i < 50; i++) { cur.next = {}; cur = cur.next as Record<string, unknown>; }
assert.equal(extractAdContext(deep), null);
console.log('✓ gateway ad context: WEBJS ctwaContext, NOWEB externalAdReply, ordinary messages untouched, bounded search');
