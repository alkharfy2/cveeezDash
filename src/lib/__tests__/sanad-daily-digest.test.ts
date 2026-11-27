import './sanad-test-guard';
import assert from 'node:assert/strict';
import { digestSelection } from '../sanad/funnel/grammar';
import { digestTextAr, digestReplyAr } from '../sanad/funnel/copy';
import { bindDigestSelection, digestItem } from '../sanad/daily/store';
import { DEFAULT_DAILY_CONFIG, parseDailyConfig } from '../sanad/daily/config';
import type { Allocation } from '../sanad/alloc/types';

assert.equal(DEFAULT_DAILY_CONFIG.enabled, false);
assert.equal(DEFAULT_DAILY_CONFIG.testScope, true);
assert.equal(DEFAULT_DAILY_CONFIG.digestAtLocal, '09:00');
assert.equal(DEFAULT_DAILY_CONFIG.summaryAtLocal, '19:00');
assert.equal(DEFAULT_DAILY_CONFIG.maxItems, 10);
for (const invalid of [{ maxItems: 11 }, { maxItems: 0 }, { maxItems: 1.5 }, { enabled: 'true' }, { digestAtLocal: '9:00' }]) assert.equal(parseDailyConfig(invalid).ok, false);
for (const value of ['1 3', '١ ٣', '۱ ۳', '1،3', '1,3', '1 و 3', '1و3', '1 1،3']) {
  assert.deepEqual(digestSelection(value), { kind: 'numbers', numbers: [1, 3] });
}
assert.deepEqual(digestSelection('كله'), { kind: 'all' });
for (const value of ['ولا واحدة', 'لا']) assert.deepEqual(digestSelection(value), { kind: 'none' });
for (const value of ['قدمت 1', '-1', '1.3', '1 3 ابعت', '', 'كله إلا 2', '👍']) assert.equal(digestSelection(value), null);
// Trailing punctuation or an emoji does not change the numbers.
for (const value of ['1،', '1.', '1 3!', '2 👍']) assert.equal(digestSelection(value)?.kind, 'numbers');
const allocation = (n: number) => ({ allocId: `stored_${n}`, applicationId: `stored_${n}_v2`, channel: n === 2 ? 'kit' : 'email' }) as Allocation;
const items = [1, 2, 3].map(n => digestItem(allocation(n), { title: `وظيفة ${n}`, employerName: 'جهة معلنة', city: 'القاهرة', confidential: n === 3 }, n));
assert.equal(items[2].employerLabel, 'جهة سرية');
assert.equal(digestItem(allocation(1), { employerName: 'اسم مخفي' }, 1, true).employerLabel, 'جهة سرية');
const text = digestTextAr(items);
assert(text.startsWith('وظايف النهارده (3):\n1. 📧 إيميل — وظيفة 1 — جهة معلنة\n2. 📎 تقدّم بنفسك'));
assert(text.includes('3. 📧 إيميل — وظيفة 3 — جهة سرية'));
assert(text.endsWith('ابعتلي أرقام اللي موافق عليها (مثلاً 1 3) أو «كله». اللي مش هتختاره مش هيتبعت. آخر ميعاد الساعة 1 الضهر.'));
const long = digestTextAr([{ ...items[0], title: 'طويل\n'.repeat(90), employerLabel: 'شركة'.repeat(40) }]);
assert.equal(long.split('\n').length, 3, 'posting newlines cannot add digest items');
assert.equal(Array.from(long.split('\n')[1]).length, 80);
assert.deepEqual(bindDigestSelection(items, { kind: 'numbers', numbers: [3, 1, 1] })?.map(i => i.applicationId), ['stored_3_v2', 'stored_1_v2']);
for (const n of [0, 4, 500, Number.MAX_SAFE_INTEGER + 1]) assert.equal(bindDigestSelection(items, { kind: 'numbers', numbers: [1, n] }), null, 'one invalid number prevents all approval');
assert.deepEqual(bindDigestSelection(items, { kind: 'all' }), items);
assert.equal(digestReplyAr({ kind: 'result', approved: [1, 3], awaitingReview: [], refused: [], declined: false }), 'تمام ✅ هقدّم على: 1، 3. هبعتلك ملخص الساعة 7 بالليل.');
assert.equal(digestReplyAr({ kind: 'result', approved: [], awaitingReview: [], refused: [{ n: 2, reason: 'approval_deadline' }], declined: false }), 'رقم 2 خلص ميعاده');
assert.equal(digestReplyAr({ kind: 'result', approved: [], awaitingReview: [1, 3], refused: [], declined: false }),
  'تمام ✅ سجلنا موافقتك على: 1، 3. فريقنا هيراجع الطلبات دي الأول قبل ما تتبعت، وهنقولك لما تتبعت أو لو مش هتتبعت.', 'all-review acknowledgement');
assert.equal(digestReplyAr({ kind: 'result', approved: [2], awaitingReview: [1, 3], refused: [{ n: 4, reason: 'approval_deadline' }], declined: false }),
  'تمام ✅ هقدّم على: 2. هبعتلك ملخص الساعة 7 بالليل.\nتمام ✅ سجلنا موافقتك على: 1، 3. فريقنا هيراجع الطلبات دي الأول قبل ما تتبعت، وهنقولك لما تتبعت أو لو مش هتتبعت.\nرقم 4 خلص ميعاده', 'mixed acknowledgement keeps ready, review and refused numbers separate');
assert.equal(digestReplyAr({ kind: 'result', approved: [], awaitingReview: [], refused: [], declined: true }), 'تمام، مش هقدّم على حاجة النهارده.');
console.log('✓ daily config, digest copy, confidential labels, truncation, strict number grammar and stored binding');
