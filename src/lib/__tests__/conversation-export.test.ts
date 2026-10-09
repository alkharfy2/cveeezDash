import assert from 'node:assert/strict';
import { episodeExportBounds, exportSender, csvRow } from '../conversation-export';
const episode = { startMs: 100, firstInboundMs: 110, clockStartMs: 150, replyAtMs: 200,
  replierUid: 'a', collection: 'gateway_messages', conversationId: 'same-id' };
assert.deepEqual(episodeExportBounds(episode, 0, 300), [110, 200]);
assert.deepEqual(episodeExportBounds(episode, 120, 180), [120, 180]);
assert.equal(episodeExportBounds(episode, 201, 300), null);
assert.equal(episodeExportBounds({ ...episode, superseded: true }, 0, 300), null);
assert.equal(episodeExportBounds({ ...episode, replyAtMs: undefined }, 0, 300), null);
const uid = 'abcdefghijklmnopqrstuvwx';
const names = new Map([[uid, 'Actual sender']]);
assert.deepEqual(exportSender({ direction: 'outbound', sentBy: uid, assignedModerator: 'other' }, names),
  { actorKind: 'human', sentBy: uid, sentByName: 'Actual sender' });
assert.equal(exportSender({ direction: 'outbound', sentBy: 'AI' }, names).actorKind, 'ai');
assert.equal(exportSender({ direction: 'outbound', sentBy: 'phone' }, names).actorKind, 'phone');
assert.equal(exportSender({ direction: 'outbound', sentBy: uid, automated: true }, names).actorKind, 'system');
assert.equal(exportSender({ direction: 'inbound' }, names).sentByName, 'العميل');
assert.equal(csvRow(['a,b', 'a"b', 'a\nb', '=formula']), '"a,b","a""b","a\nb","\'=formula"\r\n');
console.log('✓ episode bounds use persisted fields, sender attribution and CSV quoting/formula safety');
