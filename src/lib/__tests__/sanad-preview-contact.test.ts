import './sanad-test-guard';
import assert from 'node:assert/strict';
import { PREVIEW_ASKS_ENGLISH, previewMessageAr } from '../sanad/funnel/copy';
import { pickPreviewContactIndex } from '../sanad/funnel/preview';
import type { PreviewItem } from '../sanad/funnel/types';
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
// Campaign 2026-12-23: a near post can now stand before an exact one (buildFreePreview hands it over as a missing row).
const site = { url: 'https://example.com/apply', email: null };
assert.equal(pickPreviewContactIndex([none, null, site], 3), 2, 'the exact post keeps its contact after a near one');
assert.equal(pickPreviewContactIndex([null, null, none], 3), -1);

// A post that asks for English says so in its one line, exact or near, wherever it is; nobody else reads that line.
const item: PreviewItem = { rank: 1, vacancyId: 'v', titleAr: 'Customer Service (English Speaker)', roleAr: 'خدمة عملاء', employerAr: null, placeAr: 'القاهرة',
  fresh: false, channel: 'kit', reasonsAr: ['نفس تخصصك: خدمة عملاء'], contact: null };
const line = (over: Partial<PreviewItem>) => previewMessageAr({ status: 'shown', searchedPairs: 0, cacheOnly: true, items: [{ ...item, ...over }] }).split('\n').at(-1);
for (const over of [{}, { near: true }, { near: true, elsewhere: true }] as const) assert.equal(line({ ...over, asksEnglish: true }), PREVIEW_ASKS_ENGLISH);
assert.equal(line({}), item.reasonsAr[0]);
sanadLog.info('test', 'preview contact selection: exact matches only (B4)');
