import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { conversationIdFor, hmacId, newSubjectId, numberHashFor, sanadIdKey, SanadIdKeyMissing,
  simChatKey, simNumberKey } from '../sanad/funnel/ids';
import { validSubjectKey } from '../sanad/storage/files';
import { SYNTHETIC_CVS } from '../sanad/funnel/fixtures';
import { sanadLog } from '../sanad/redact';

const mutableEnv: Record<string, string | undefined> = process.env;
const previous = mutableEnv.NODE_ENV;
try {
  mutableEnv.NODE_ENV = 'test';
  const a = { SANAD_ID_PEPPER: 'a'.repeat(32) }, b = { SANAD_ID_PEPPER: 'b'.repeat(32) };
  assert.deepEqual(sanadIdKey({ SANAD_ID_PEPPER: ` ${a.SANAD_ID_PEPPER} ` }), Buffer.from(a.SANAD_ID_PEPPER));
  const chatKey = simChatKey('staff', 'تجربة');
  assert.equal(chatKey, 'staff:تجربة');
  assert.equal(simNumberKey('staff', 'تجربة'), 'sim:staff:تجربة');
  assert.equal(conversationIdFor('sim', chatKey, a), conversationIdFor('sim', chatKey, a));
  assert.notEqual(conversationIdFor('sim', chatKey, a), conversationIdFor('sim', chatKey, b));
  assert.notEqual(conversationIdFor('sim', chatKey, a), conversationIdFor('gateway', chatKey, a));
  assert.notEqual(conversationIdFor('sim', simChatKey('staff2', 'تجربة'), a), conversationIdFor('sim', chatKey, a));
  assert.equal(numberHashFor('01000000000', a), numberHashFor('01000000000', a));
  assert.notEqual(numberHashFor('01000000000', a), numberHashFor('01000000000', b));
  assert.notEqual(numberHashFor(simNumberKey('staff', '01000000000'), a), numberHashFor('01000000000', a));
  assert.notEqual(hmacId(sanadIdKey(a), 'num', chatKey), hmacId(sanadIdKey(a), 'conv', chatKey));
  assert.equal(hmacId(sanadIdKey(a), 'num', chatKey), createHmac('sha256', sanadIdKey(a))
    .update(`num|${chatKey}`).digest('base64url').slice(0, 32));
  assert.match(conversationIdFor('sim', chatKey, a), /^sim_[A-Za-z0-9_-]{32}$/);
  assert.throws(() => sanadIdKey({ NODE_ENV: 'production' }), SanadIdKeyMissing);
  assert.throws(() => sanadIdKey({ NODE_ENV: 'production', SANAD_ID_PEPPER: 'x'.repeat(31) }), SanadIdKeyMissing);
  assert.deepEqual(sanadIdKey({ SANAD_ID_PEPPER: 'short' }), sanadIdKey({}));
  mutableEnv.NODE_ENV = 'production';
  assert.throws(() => sanadIdKey({ NODE_ENV: 'test' }), SanadIdKeyMissing);
  assert.deepEqual(sanadIdKey(a), Buffer.from(a.SANAD_ID_PEPPER));
  const ids = Array.from({ length: 100 }, () => newSubjectId());
  assert.equal(new Set(ids).size, ids.length);
  ids.forEach(id => { assert.ok(validSubjectKey(id)); assert.match(id, /^s[A-Za-z0-9_-]{22}$/); });
  SYNTHETIC_CVS.forEach(cv => { assert.ok(cv.text.length >= 300); assert.ok(cv.labelAr); });
  sanadLog.info('test', 'Passed keyed funnel identities and synthetic fixtures');
} finally {
  if (previous === undefined) delete mutableEnv.NODE_ENV; else mutableEnv.NODE_ENV = previous;
}
