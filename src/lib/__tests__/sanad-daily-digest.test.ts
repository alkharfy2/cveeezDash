import './sanad-test-guard';
import assert from 'node:assert/strict';
import { digestSelection } from '../sanad/funnel/grammar';
import { digestTextAr, digestReplyAr, bounceClarifyAr } from '../sanad/funnel/copy';
import { bindDigestSelection, digestItem, digestItemsForTurn, digestIdFor } from '../sanad/daily/store';
import { DEFAULT_DAILY_CONFIG, parseDailyConfig } from '../sanad/daily/config';
import { cairoAt, parseAllocConfig } from '../sanad/alloc/config';
import type { Allocation } from '../sanad/alloc/types';
import type { Firestore } from 'firebase-admin/firestore';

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
const allocation = (n: number) => ({ allocId: `stored_${n}`, applicationId: `stored_${n}_v2`, channel: n === 2 ? 'kit' : 'email', applyInbox: n === 2 ? null : 'private-hr@Company.COM' }) as Allocation;
const items = [1, 2, 3].map(n => digestItem(allocation(n), { title: `وظيفة ${n}`, employerName: 'جهة معلنة', city: 'القاهرة', confidential: n === 3 }, n));
assert.equal(items[2].employerLabel, 'جهة سرية');
assert.equal(digestItem(allocation(1), { employerName: 'اسم مخفي' }, 1, true).employerLabel, 'جهة سرية');
const text = digestTextAr(items);
assert(text.startsWith('وظايف النهارده (3):\n1. 📧 إيميل — وظيفة 1 — جهة معلنة — هيتبعت على: company.com\n2. 📎 تقدّم بنفسك'));
assert(text.includes('3. 📧 إيميل — وظيفة 3 — جهة سرية'));
assert(text.endsWith('ابعتلي أرقام اللي موافق عليها (مثلاً 1 3) أو «كله». اللي مش هتختاره مش هيتبعت. آخر ميعاد الساعة 1 الضهر.'));
for (const [time, expected] of [['11:45', '11:45 الصبح'], ['14:05', '2:05 الضهر'], ['18:00', '6 بالليل']]) {
  assert(digestTextAr(items.map(item => ({ ...item, replyDeadlineLocal: time }))).endsWith(`آخر ميعاد الساعة ${expected}.`),
    `non-default digest deadline ${time}`);
}
assert.equal(digestTextAr([{ ...items[0], auto: true, replyDeadlineLocal: '14:30' }]),
  digestTextAr([{ ...items[0], auto: true }]), 'configured times leave the two-hour cancellation copy unchanged');
const long = digestTextAr([{ ...items[0], title: 'طويل\n'.repeat(90), employerLabel: 'شركة'.repeat(40) }]);
assert.equal(long.split('\n').length, 3, 'posting newlines cannot add digest items');
assert.equal(Array.from(long.split('\n')[1].split(' — هيتبعت على: ')[0]).length, 80);
assert(long.split('\n')[1].endsWith(' — هيتبعت على: company.com'), 'long titles cannot hide the destination');
// The recipient comes from the allocation, even for confidential employers or a different posting inbox.
const destinationItem = digestItem(allocation(1), { title: 'محاسب', employerName: 'شركة', applyInbox: 'other@posting.example' }, 1, true);
assert.equal(destinationItem.destinationDomain, 'company.com', 'allocation recipient domain is canonical');
for (const auto of [false, true]) {
  const notice = digestTextAr([{ ...destinationItem, auto }]);
  assert(notice.includes('هيتبعت على: company.com'), 'ordinary and autopilot email items show the allocation domain');
  assert(notice.includes('جهة سرية'));
  assert(!notice.includes('private-hr') && !notice.includes('posting.example') && !notice.includes('@'), 'destination reveals no full address');
  assert.equal(notice.includes('(هيتبعت تلقائي)'), auto);
}
assert.equal(items[1].destinationDomain, null);
assert(!digestTextAr([items[1]]).includes('هيتبعت على:'), 'kit items have no email destination');
assert.equal(digestItem({ ...allocation(1), applyInbox: 'private@gmail.com' }, {}, 1).destinationDomain, 'gmail.com', 'free-mail domains remain visible');
assert(!digestTextAr([{ ...items[0], destinationDomain: undefined }]).includes('undefined'), 'older digests remain readable');
const bidiMarks = '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\u200E\u200F';
const bidiItem = { ...items[0], title: `${bidiMarks}محاسب\n أول`, employerLabel: `شركة${bidiMarks} مصر` };
const cleanDigest = digestTextAr([bidiItem]);
assert(cleanDigest.includes('1. 📧 إيميل — محاسب أول — شركة مصر'), 'bidi removal preserves Arabic titles, punctuation and numbering');
assert.doesNotMatch(cleanDigest, /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/u);
assert.equal(bounceClarifyAr([bidiItem]).split('\n')[1], '1. محاسب أول — شركة مصر', 'summary lines strip bidi controls and collapse whitespace');
assert.deepEqual(bindDigestSelection(items, { kind: 'numbers', numbers: [3, 1, 1] })?.map(i => i.applicationId), ['stored_3_v2', 'stored_1_v2']);
for (const n of [0, 4, 500, Number.MAX_SAFE_INTEGER + 1]) assert.equal(bindDigestSelection(items, { kind: 'numbers', numbers: [1, n] }), null, 'one invalid number prevents all approval');
assert.deepEqual(bindDigestSelection(items, { kind: 'all' }), items);
assert.equal(digestReplyAr({ kind: 'result', approved: [1, 3], awaitingReview: [], refused: [], declined: false }), 'تمام ✅ هقدّم على: 1، 3. هبعتلك ملخص الساعة 7 بالليل.');
assert.equal(digestReplyAr({ kind: 'result', approved: [1, 3], awaitingReview: [], refused: [], declined: false, summaryAtLocal: '20:30' }),
  'تمام ✅ هقدّم على: 1، 3. هبعتلك ملخص الساعة 8:30 بالليل.', 'non-default summary time in digest approval reply');
assert.equal(digestReplyAr({ kind: 'result', approved: [], awaitingReview: [], refused: [{ n: 2, reason: 'approval_deadline' }], declined: false }), 'رقم 2 خلص ميعاده');
assert.equal(digestReplyAr({ kind: 'result', approved: [], awaitingReview: [1, 3], refused: [], declined: false }),
  'تمام ✅ سجلنا موافقتك على: 1، 3. فريقنا هيراجع الطلبات دي الأول، واللي يعدّي المراجعة هيتبعت.', 'all-review acknowledgement');
assert.equal(digestReplyAr({ kind: 'result', approved: [2], awaitingReview: [1, 3], refused: [{ n: 4, reason: 'approval_deadline' }], declined: false }),
  'تمام ✅ هقدّم على: 2. هبعتلك ملخص الساعة 7 بالليل.\nتمام ✅ سجلنا موافقتك على: 1، 3. فريقنا هيراجع الطلبات دي الأول، واللي يعدّي المراجعة هيتبعت.\nرقم 4 خلص ميعاده', 'mixed acknowledgement keeps ready, review and refused numbers separate');
assert.equal(digestReplyAr({ kind: 'result', approved: [], awaitingReview: [], refused: [], declined: true }), 'تمام، مش هقدّم على حاجة النهارده.');
console.log('✓ daily config, digest copy, confidential labels, truncation, strict number grammar and stored binding');

async function deadlineCases() {
  const ymd = '2026-11-26', convId = 'unit_conv', nowMs = cairoAt(ymd, '09:00');
  const configured = parseAllocConfig({ ackDeadlineLocal: '14:30', workEndLocal: '18:15' });
  assert(configured.ok);
  const a = { ...allocation(1), convId, digestYmd: ymd, digestDeliveredAtMs: null,
    ackDeadlineMs: cairoAt(ymd, configured.config.ackDeadlineLocal),
    approvalDeadlineMs: cairoAt(ymd, configured.config.workEndLocal), deliverDeadlineMs: null };
  const stored = new Map<string, unknown>([
    [`sanad_digests/${digestIdFor(convId, ymd)}`, { convId, ymd, status: 'built', items: [items[0]] }],
    [`sanad_allocations/${a.allocId}`, a],
  ]);
  const doc = (path: string) => ({ get: async () => ({ data: () => stored.get(path) }) });
  const db = { collection: (path: string) => ({ doc: (id: string) => doc(`${path}/${id}`) }),
    getAll: async (...refs: ReturnType<typeof doc>[]) => Promise.all(refs.map(ref => ref.get())) } as unknown as Firestore;
  const pending = await digestItemsForTurn(db, convId, digestIdFor(convId, ymd), nowMs);
  assert(pending);
  assert(digestTextAr(pending).endsWith('آخر ميعاد الساعة 2:30 الضهر.'), 'digest service passes the configured acknowledgment cutoff before delivery');
  stored.set(`sanad_allocations/${a.allocId}`, { ...a, digestDeliveredAtMs: nowMs });
  const delivered = await digestItemsForTurn(db, convId, digestIdFor(convId, ymd), nowMs);
  assert(delivered);
  assert(digestTextAr(delivered).endsWith('آخر ميعاد الساعة 6:15 بالليل.'), 'delivered email uses its allocation approval deadline instead of the acknowledgment cutoff');
  assert.equal(items[0].replyDeadlineLocal, undefined, 'display deadlines do not mutate the immutable stored item mapping');
  console.log('✓ configured acknowledgment cutoff and delivered-email approval deadline');
}
deadlineCases().catch(error => { console.error(error); process.exitCode = 1; });
