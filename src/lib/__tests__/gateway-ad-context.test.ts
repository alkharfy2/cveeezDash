import assert from 'node:assert/strict';
import { extractAdContext } from '../gateway/ad-context';

// WEBJS engine: _data.ctwaContext — the summary, the field names WhatsApp sent, and the opaque click data
const webjs = extractAdContext({ id: 'x', body: 'السلام عليكم', _data: { notifyName: 'عميل', ctwaContext: {
  conversionSource: 'FB_Ads', conversionData: 'Q2xpY2tEYXRh', sourceUrl: 'https://fb.me/abc', sourceId: '120245134397480484', sourceType: 'ad', title: 'سي في ATS بـ250', description: 'اطلب دلوقتي', mediaUrl: 'https://cdn/x.jpg', thumbnail: 'AAAA'.repeat(200),
} } });
const { keys, ...summary } = webjs!;
assert.deepEqual(summary, {
  path: '_data.ctwaContext', title: 'سي في ATS بـ250', body: 'اطلب دلوقتي', sourceUrl: 'https://fb.me/abc', sourceId: '120245134397480484', sourceType: 'ad', mediaUrl: 'https://cdn/x.jpg', conversionSource: 'FB_Ads', conversionData: 'Q2xpY2tEYXRh',
});
assert.deepEqual(keys, ['conversionSource', 'conversionData', 'sourceUrl', 'sourceId', 'sourceType', 'title', 'description', 'mediaUrl', 'thumbnail']);
// A click id elsewhere in the payload (any *clid* key) is picked up with its path.
const elsewhere = extractAdContext({ _data: { ctwaContext: { sourceId: '7', conversionSource: 'FB_Ads' }, extra: { adInfo: { ctwa_clid: 'ARAkLz' } } } });
assert.equal(elsewhere?.ctwaClid, 'ARAkLz');
assert.equal(elsewhere?.clidPath, '_data.extra.adInfo.ctwa_clid');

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
