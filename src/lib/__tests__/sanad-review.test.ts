import './sanad-test-guard';
import assert from 'node:assert/strict';
import { DEFAULT_REVIEW_CONFIG, inSample, isReviewer } from '../sanad/review/config';
import { summaryTextAr } from '../sanad/funnel/copy';
import { summaryHasContent } from '../sanad/daily/summary-store';
import type { Summary } from '../sanad/daily/types';

// Deterministic: every slot and every retry draw the same answer for the same id.
for (const id of ['a', 'alloc_1_v1', 'x'.repeat(200)]) assert.equal(inSample('application', id, 5), inSample('application', id, 5));
assert.equal(inSample('application', 'any', 0), false);
assert.equal(inSample('application', 'any', 100), true);
assert.equal(inSample('application', 'any', Number.NaN), false);
const ids = Array.from({ length: 20_000 }, (_, i) => `alloc_${i}_v1`);
const share = ids.filter(id => inSample('application', id, 5)).length / ids.length;
assert(share > 0.04 && share < 0.06, `5% sample drew ${share}`);
// Job and application samples are independent draws.
assert.notDeepEqual(ids.slice(0, 2000).map(id => inSample('job', id, 50)), ids.slice(0, 2000).map(id => inSample('application', id, 50)));
assert.equal(isReviewer({ ...DEFAULT_REVIEW_CONFIG, reviewerUids: ['u1'] }, 'u1'), true);
assert.equal(isReviewer(DEFAULT_REVIEW_CONFIG, 'u1'), false, 'no configured reviewer: nobody reviews, items wait');
assert.deepEqual(DEFAULT_REVIEW_CONFIG.reviewerUids, []);
assert.equal(DEFAULT_REVIEW_CONFIG.samplePct, 5);

const base: Summary = { convId: 'c', subjectId: 's', ymd: '2026-11-23', createdAtMs: 0, status: 'built', sent: [], unanswered: 0,
  kits: [], weekly: null, extras: [], offers: [] };
assert.equal(summaryHasContent(base), false);
assert.equal(summaryHasContent({ ...base, reviewing: 2 }), true);
assert.equal(summaryHasContent({ ...base, rejected: 1 }), true);
const text = summaryTextAr({ ...base, reviewing: 2, rejected: 1 });
assert.match(text, /2 من الطلبات اللي وافقت عليها لسه بيراجعها فريقنا/);
assert.match(text, /1 وظيفة شلناها بعد مراجعة الجودة/);
assert.doesNotMatch(summaryTextAr(base), /مراجعة/);
console.log('✓ review sample determinism, reviewer list, summary review lines');
