import './sanad-test-guard';
import assert from 'node:assert/strict';
import { pickPreviewContactIndex } from '../sanad/funnel/preview';
import { sanadLog } from '../sanad/redact';

// Audit B4: the single revealed contact in a free preview may only come from an exact match.
// A "near" top-up job (index >= exactCount) must never carry the exposed contact.
const none = { url: null, email: null };
assert.equal(pickPreviewContactIndex([none, none, none], 3), -1);
assert.equal(pickPreviewContactIndex([{ url: 'https://example.com/apply', email: null }, none, none], 3), 0);
// Site URL is preferred over email across exact matches.
assert.equal(pickPreviewContactIndex([{ url: null, email: 'a@example.com' }, { url: 'https://example.com/apply', email: null }], 2), 1);
assert.equal(pickPreviewContactIndex([{ url: null, email: 'a@example.com' }, none], 2), 0);
// The B4 regression: contacts that exist ONLY on near top-ups are never revealed.
assert.equal(pickPreviewContactIndex([none, { url: 'https://example.com/apply', email: null }], 1), -1);
assert.equal(pickPreviewContactIndex([none, none, { url: null, email: 'a@example.com' }], 2), -1);
assert.equal(pickPreviewContactIndex([{ url: 'https://example.com/apply', email: null }], 0), -1, 'no exact matches → no contact at all');
assert.equal(pickPreviewContactIndex([null, { url: 'https://example.com/apply', email: null }], 2), 1, 'missing evidence rows are skipped');
sanadLog.info('test', 'preview contact selection: exact matches only (B4)');
