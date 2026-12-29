import './sanad-test-guard';
import assert from 'node:assert/strict';
import { digestSelection } from '../sanad/funnel/grammar';
import { digestTextAr, digestReplyAr, bounceClarifyAr, jobsScheduleAr, GMAIL_CONNECT_HINT } from '../sanad/funnel/copy';
import { bindDigestSelection, digestItem, digestItemsForTurn, digestIdFor, replyToDigest } from '../sanad/daily/store';
import { DEFAULT_DAILY_CONFIG, parseDailyConfig, nextDigestAt, readNextDigestAt, readNextListAt } from '../sanad/daily/config';
import { cairoAt, parseAllocConfig } from '../sanad/alloc/config';
import type { Allocation } from '../sanad/alloc/types';
import type { DigestReply } from '../sanad/daily/types';
import type { Firestore } from 'firebase-admin/firestore';

assert.equal(DEFAULT_DAILY_CONFIG.enabled, false);
assert.equal(DEFAULT_DAILY_CONFIG.testScope, true);
assert.equal(DEFAULT_DAILY_CONFIG.digestAtLocal, '09:00');
assert.equal(DEFAULT_DAILY_CONFIG.summaryAtLocal, '19:00');
assert.equal(DEFAULT_DAILY_CONFIG.maxItems, 10);
// Fixed Cairo dates: Dec 3 is Thursday, Dec 6 is Sunday. No host clock/timezone assumptions.
const noHolidays = new Set<string>();
assert.equal(nextDigestAt(cairoAt('2026-12-03', '09:01'), DEFAULT_DAILY_CONFIG, noHolidays), cairoAt('2026-12-06', '09:00'));
assert.equal(nextDigestAt(cairoAt('2026-12-06', '08:00'), DEFAULT_DAILY_CONFIG, noHolidays), cairoAt('2026-12-06', '09:00'));
assert.equal(nextDigestAt(cairoAt('2026-12-06', '09:00'), DEFAULT_DAILY_CONFIG, noHolidays), cairoAt('2026-12-07', '09:00'), 'strictly after now, even at the exact scheduled minute');
assert.equal(nextDigestAt(cairoAt('2026-12-03', '10:00'), DEFAULT_DAILY_CONFIG, new Set(['2026-12-06'])), cairoAt('2026-12-07', '09:00'), 'skip a holiday after the weekend');
assert.equal(nextDigestAt(cairoAt('2026-12-06', '08:00'), DEFAULT_DAILY_CONFIG, new Set(['2026-12-06'])), cairoAt('2026-12-07', '09:00'), 'today can be a holiday');
assert.equal(nextDigestAt(cairoAt('2026-12-06', '10:00'), { digestAtLocal: '13:30' }, noHolidays), cairoAt('2026-12-06', '13:30'));
assert.equal(nextDigestAt(cairoAt('2026-12-06', '13:30'), { digestAtLocal: '13:30' }, noHolidays), cairoAt('2026-12-07', '13:30'));
assert.equal(nextDigestAt(cairoAt('2026-07-05', '08:00'), DEFAULT_DAILY_CONFIG, noHolidays), Date.parse('2026-07-05T06:00:00Z'), 'summer uses Cairo DST');
for (const [hhmm, friendly] of [['09:00', '9 الصبح'], ['13:30', '1:30 الضهر'], ['16:00', '4 العصر'], ['20:15', '8:15 بالليل']]) {
  const reply = jobsScheduleAr(cairoAt('2026-12-06', hhmm), cairoAt('2026-12-06', '08:00'), true);
  assert(reply.includes(`كل يوم شغل الساعة ${friendly} بتوقيت القاهرة`));
  assert(reply.includes(`القايمة الجاية: النهارده الساعة ${friendly} 📋`));
  assert(!reply.includes(GMAIL_CONNECT_HINT));
}
const staticSchedule = jobsScheduleAr(null, cairoAt('2026-12-03', '10:00'), true);
assert.equal(jobsScheduleAr(cairoAt('2026-12-07', '09:00'), cairoAt('2026-12-06', '10:00'), true, true),
  'قايمة النهارده بتتجهز وهتوصلك خلال شوية 📋');
assert(!staticSchedule.includes('الساعة'), 'an unknown schedule never states a default hour'); assert(staticSchedule.includes('الجمعة والسبت والإجازات الرسمية'));
assert(!staticSchedule.includes('القايمة الجاية:'));
assert.equal(jobsScheduleAr(null, cairoAt('2026-12-03', '10:00'), false), staticSchedule + '\n' + GMAIL_CONNECT_HINT);
assert(jobsScheduleAr(cairoAt('2026-12-06', '09:00'), cairoAt('2026-12-03', '10:00'), true).includes('القايمة الجاية: الأحد الساعة 9 الصبح'));
assert(jobsScheduleAr(cairoAt('2026-12-07', '09:00'), cairoAt('2026-12-06', '10:00'), true).includes('القايمة الجاية: بكرة الساعة 9 الصبح'));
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
const testNotice = '🧪 ده اختبار: إيميلات التقديم بتروح لصندوق فريق سند للتجربة، مش للشركة. ملفات «تقدّم بنفسك» روابطها حقيقية، ولو قدّمت منها يبقى تقديم حقيقي.';
assert(!text.includes('🧪'), 'live and legacy items have no test notice');
for (const testNumbers of [[1, 2, 3], [2]]) {
  const scoped = items.map(item => testNumbers.includes(item.n) ? { ...item, test: true as const } : item);
  assert.equal(digestTextAr(scoped), text + '\n' + testNotice, 'test and mixed lists append exactly one full notice');
}
assert.equal(digestTextAr([{ ...items[1], test: true }]), digestTextAr([items[1]]) + '\n' + testNotice,
  'test kits disclose that their application links are real');
assert.equal(digestTextAr([{ ...items[0], auto: true, test: true }]), digestTextAr([{ ...items[0], auto: true }]) + '\n' + testNotice,
  'autopilot lists append the notice without changing their instructions');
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
// DECISIONS #83: a kit delivered in the approval turn is not promised for the evening summary.
assert.equal(digestReplyAr({ kind: 'result', approved: [1, 3], awaitingReview: [], refused: [], declined: false }, [3]),
  'تمام ✅ هقدّم على: 1. هبعتلك ملخص الساعة 7 بالليل.\nتمام ✅ ملف رقم 3 ولينك التقديم بتوعه وصلوك تحت 👇', 'immediate kit is acknowledged as delivered now');
assert.equal(digestReplyAr({ kind: 'result', approved: [2], awaitingReview: [], refused: [], declined: false }, [2]),
  'تمام ✅ ملف رقم 2 ولينك التقديم بتوعه وصلوك تحت 👇', 'kit-only approval never mentions the evening summary');
const replyTestNotice = '🧪 (اختبار: الإيميل هيروح لصندوق فريق سند، مش للشركة)';
const replies: DigestReply[] = [
  { kind: 'result', approved: [1, 2], awaitingReview: [], refused: [], declined: false },
  { kind: 'result', approved: [], awaitingReview: [1, 2], refused: [], declined: false },
  { kind: 'result', approved: [1], awaitingReview: [2], refused: [{ n: 3, reason: 'approval_deadline' }], declined: false },
];
for (const reply of replies) {
  assert(reply.kind === 'result');
  const live = digestReplyAr(reply);
  assert(!live.includes('🧪'));
  assert.equal(digestReplyAr({ ...reply, test: false }), live, 'explicit live scope preserves the original reply');
  assert.equal(digestReplyAr({ ...reply, test: true }), live + '\n' + replyTestNotice,
    'approved, awaiting-review and mixed replies append exactly one notice');
}
for (const declined of [false, true]) {
  for (const refused of [[], [{ n: 1, reason: 'approval_deadline' }]]) {
    const reply = { kind: 'result' as const, approved: [], awaitingReview: [], refused, declined };
    assert.equal(digestReplyAr({ ...reply, test: true }), digestReplyAr(reply), 'no notice when nothing was approved or awaits review');
  }
}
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
  assert(digestTextAr(pending).endsWith('آخر ميعاد الساعة 6:15 بالليل.'), 'the list names the time a yes is taken until, not our own cutoff for sending it');
  stored.set(`sanad_allocations/${a.allocId}`, { ...a, digestDeliveredAtMs: nowMs });
  const delivered = await digestItemsForTurn(db, convId, digestIdFor(convId, ymd), nowMs);
  assert(delivered);
  assert(digestTextAr(delivered).endsWith('آخر ميعاد الساعة 6:15 بالليل.'), 'delivered email uses its allocation approval deadline instead of the acknowledgment cutoff');
  // A kit alone is taken until midnight; beside an email the earlier one is named.
  const kit = { ...a, allocId: items[1].allocId, applicationId: items[1].applicationId, channel: 'kit' as const, approvalDeadlineMs: null, deliverDeadlineMs: cairoAt('2026-11-27', '00:00') };
  stored.set(`sanad_allocations/${kit.allocId}`, kit);
  for (const [list, expected] of [[[items[1]], '12 بالليل'], [[items[1], items[0]], '6:15 بالليل']] as const) {
    stored.set(`sanad_digests/${digestIdFor(convId, ymd)}`, { convId, ymd, status: 'built', items: list });
    const shown = await digestItemsForTurn(db, convId, digestIdFor(convId, ymd), nowMs);
    assert(shown); assert(digestTextAr(shown).endsWith(`آخر ميعاد الساعة ${expected}.`), expected);
  }
  assert.equal(items[0].replyDeadlineLocal, undefined, 'display deadlines do not mutate the immutable stored item mapping');
  console.log('✓ the reply deadline in the list: email, kit until midnight, and both');
}
deadlineCases().catch(error => { console.error(error); process.exitCode = 1; });

async function scheduleConfigCases() {
  const stored = new Map<string, unknown>([
    ['sanad_config/daily', { digestAtLocal: '13:30' }],
    ['sanad_config/holidays', { dates: ['2026-12-06'] }],
  ]);
  const reads: string[] = [];
  const db = { doc: (path: string) => ({ get: async () => {
    reads.push(path); return { exists: stored.has(path), data: () => stored.get(path) };
  } }) } as unknown as Firestore;
  assert.equal(await readNextDigestAt(db, cairoAt('2026-12-03', '14:00')), cairoAt('2026-12-07', '13:30'),
    'schedule reads the digest config and the cron holiday document');
  assert.deepEqual(reads.sort(), ['sanad_config/daily', 'sanad_config/holidays']);
  stored.set('sanad_config/daily', { digestAtLocal: 'invalid' });
  await assert.rejects(readNextDigestAt(db, cairoAt('2026-12-03', '14:00')), /Invalid daily schedule/u);
  // S1#11: the first-list promise follows the daily switch, today's allocation run and the customer's reservation.
  const morning = cairoAt('2026-12-03', '10:00'), today = cairoAt('2026-12-03', '13:30'), monday = cairoAt('2026-12-07', '13:30');
  const listAt = (reserved: boolean) => readNextListAt(db, morning, { reservedOn: async ymd => { assert.equal(ymd, '2026-12-03'); return reserved; } });
  stored.set('sanad_config/daily', { digestAtLocal: '13:30', enabled: false });
  assert.equal(await listAt(false), null, 'no promise while daily lists are off');
  stored.set('sanad_config/daily', { digestAtLocal: '13:30', enabled: true });
  assert.equal(await listAt(false), today, 'before the allocation run: today');
  stored.set('sanad_alloc_runs/2026-12-03', { state: 'complete' });
  assert.equal(await listAt(true), today, 'reserved in today\'s run: today');
  assert.equal(await listAt(false), monday, 'today\'s run passed them by: next working day (holiday skipped)');
}
scheduleConfigCases().catch(error => { console.error(error); process.exitCode = 1; });

async function replyScopeCases() {
  const ymd = '2026-11-26', convId = 'scope_conv', nowMs = cairoAt(ymd, '10:00');
  const digestPath = `sanad_digests/${digestIdFor(convId, ymd)}`;
  const stored = new Map<string, unknown>([
    ['sanad_config/daily', { enabled: true }],
    [`sanad_conversations/${convId}`, { subjectId: 'subject', state: { owner: 'sanad', stage: 'active', paid: {}, consent: {} } }],
  ]);
  const doc = (path: string) => ({ get: async () => ({ exists: stored.has(path), data: () => stored.get(path) }) });
  const noRows = (): unknown => ({ where: noRows, get: async () => ({ docs: [] }) });
  const db = { doc, collection: (path: string) => ({ doc: (id: string) => doc(`${path}/${id}`), where: noRows }),
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => work({
      get: (ref: ReturnType<typeof doc>) => ref.get(),
      update: () => assert.fail('already-approved fixtures must not rewrite stored content'),
    }) } as unknown as Firestore;
  for (const testNumbers of [[], [1, 2, 3], [2]]) {
    const scoped = items.map(item => testNumbers.includes(item.n) ? { ...item, test: true as const } : item);
    const digest = { convId, ymd, subjectId: 'subject', status: 'built', messageRef: 'dispatched_digest', createdAtMs: nowMs - 1000, turnCommittedAtMs: nowMs - 1000, items: scoped };
    stored.set(digestPath, digest);
    const original = JSON.stringify(digest);
    for (const item of scoped) {
      // Legacy stored items may lack a flag even when their allocation is test scope.
      stored.set(`sanad_allocations/${item.allocId}`, { ...allocation(item.n), convId, digestYmd: ymd, scope: 'test',
        state: 'reserved', approvedAtMs: nowMs - 1, digestDeliveredAtMs: nowMs - 1000, approvalDeadlineMs: nowMs + 60_000 });
      stored.set(`sanad_tailored/${item.applicationId}`, { status: item.n === 2 ? 'needs_review' : 'ready' });
    }
    for (const numbers of [[1], [2], [1, 2, 3]]) {
      const reply = await replyToDigest(db, convId, { kind: 'numbers', numbers }, { nowMs, inboundAtMs: nowMs });
      assert(reply.kind === 'result');
      assert.equal(reply.test, numbers.some(n => testNumbers.includes(n)) ? true : undefined,
        'scope comes only from the approved or awaiting-review stored items');
      assert.deepEqual(reply.approved, numbers.filter(n => n !== 2));
      assert.deepEqual(reply.awaitingReview, numbers.filter(n => n === 2));
    }
    stored.set(`sanad_allocations/${items[1].allocId}`, { ...allocation(2), convId, digestYmd: ymd, approvalDeadlineMs: nowMs });
    const refused = await replyToDigest(db, convId, { kind: 'numbers', numbers: [1, 2] }, { nowMs, inboundAtMs: nowMs });
    assert(refused.kind === 'result');
    assert.equal(refused.test, testNumbers.includes(1) ? true : undefined, 'a refused test item does not mark an approved live reply as test');
    assert.equal(JSON.stringify(stored.get(digestPath)), original, 'replying never patches a stored digest or its content hash');
  }
}
replyScopeCases().catch(error => { console.error(error); process.exitCode = 1; });

async function repeatApprovalCases() {
  // Dec 16 live (test 3): «كله» arrived twice; the second turn promised to apply to five kits that were already
  // queued and promised an evening summary that never came. A repeat acknowledges what already went out.
  const ymd = '2026-11-26', convId = 'repeat_conv', nowMs = cairoAt(ymd, '10:00');
  const stored = new Map<string, unknown>([
    ['sanad_config/daily', { enabled: true }],
    [`sanad_conversations/${convId}`, { subjectId: 'subject', state: { owner: 'sanad', stage: 'active', paid: {}, consent: {} } }],
    [`sanad_digests/${digestIdFor(convId, ymd)}`, { convId, ymd, subjectId: 'subject', status: 'built', messageRef: 'dispatched_digest',
      createdAtMs: nowMs - 1000, turnCommittedAtMs: nowMs - 1000, items }],
  ]);
  const outbox: Record<string, unknown>[] = [];
  const doc = (path: string) => ({ get: async () => ({ exists: stored.has(path), data: () => stored.get(path) }) });
  const query = (filters: [string, unknown][]): unknown => ({
    where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
    get: async () => ({ docs: outbox.filter(e => filters.every(([f, v]) => e[f] === v)).map(e => ({ data: () => e })) }),
  });
  const db = { doc, collection: (path: string) => ({ doc: (id: string) => doc(`${path}/${id}`),
    where: (field: string, _op: string, value: unknown) => { assert.equal(path, 'sanad_outbox'); return query([[field, value]]); } }),
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => work({
      get: (ref: ReturnType<typeof doc>) => ref.get(),
      update: () => assert.fail('a repeated approval never rewrites stored content'),
    }) } as unknown as Firestore;
  const alloc = (n: number, state: string) => stored.set(`sanad_allocations/stored_${n}`, { ...allocation(n), convId, digestYmd: ymd,
    scope: 'live', state, approvedAtMs: nowMs - 60_000, digestDeliveredAtMs: nowMs - 1000, approvalDeadlineMs: nowMs + 60_000 });
  for (const n of [1, 2, 3]) stored.set(`sanad_tailored/stored_${n}_v2`, { status: 'ready' });
  const all = async () => { const r = await replyToDigest(db, convId, { kind: 'all' }, { nowMs, inboundAtMs: nowMs }); assert(r.kind === 'result'); return r; };

  // 1 = email already sent, 2 = kit queued in the first turn, 3 = email approved and still waiting for the send.
  alloc(1, 'consumed'); alloc(2, 'reserved'); alloc(3, 'reserved');
  outbox.push({ convId, kitApplicationId: 'stored_2_v2', status: 'queued' });
  let reply = await all();
  assert.deepEqual(reply.alreadySent, [{ n: 1, channel: 'email' }, { n: 2, channel: 'kit' }]);
  assert.deepEqual(reply.approved, [3], 'an approved email still waiting for its send keeps the evening promise');
  assert.equal(digestReplyAr(reply),
    'تمام ✅ هقدّم على: 3. هبعتلك ملخص الساعة 7 بالليل.\nملف رقم 2 اتبعتلك قبل كده 👆\nرقم 1 موافقتك عليه متسجلة قبل كده ✅');

  // A delivered kit is acknowledged too; an approved kit nobody queued yet (held, prepare failed) is still approved.
  outbox.length = 0; alloc(1, 'reserved'); alloc(2, 'delivered'); alloc(3, 'delivered');
  stored.set('sanad_allocations/stored_3', { ...(stored.get('sanad_allocations/stored_3') as object), channel: 'kit' });
  reply = await all();
  assert.deepEqual(reply.alreadySent, [{ n: 2, channel: 'kit' }, { n: 3, channel: 'kit' }]);
  assert.deepEqual(reply.approved, [1]);
  const kitsOnly = digestReplyAr({ ...reply, approved: [] });
  assert.equal(kitsOnly, 'ملفات رقم 2، 3 اتبعتولك قبل كده 👆', 'a pure repeat never says «هقدّم» and never promises a summary');
  alloc(2, 'reserved');
  reply = await all();
  assert.deepEqual(reply.approved, [1, 2], 'a kit that never reached the outbox is approved again, so this turn can deliver it');

}
repeatApprovalCases().catch(error => { console.error(error); process.exitCode = 1; });

async function dispatchProofCases() {
  const convId = 'dispatch_proof', ymd = '2026-12-03', nowMs = cairoAt(ymd, '10:00');
  const digest = { convId, ymd, subjectId: 'subject', status: 'built', createdAtMs: nowMs - 2000,
    turnCommittedAtMs: nowMs - 1000, items: [items[0]] };
  const stored = new Map<string, unknown>([
    ['sanad_config/daily', { enabled: true }],
    [`sanad_conversations/${convId}`, { subjectId: 'subject', transport: 'gateway', state: { owner: 'sanad', stage: 'active', paid: {}, consent: {} } }],
  ]);
  const doc = (path: string) => ({ get: async () => ({ exists: stored.has(path), data: () => stored.get(path) }) });
  const db = { doc, collection: (path: string) => ({ doc: (id: string) => doc(`${path}/${id}`) }) } as unknown as Firestore;
  const reply = (proof: object) => {
    stored.set(`sanad_digests/${digestIdFor(convId, ymd)}`, { ...digest, ...proof });
    return replyToDigest(db, convId, { kind: 'numbers', numbers: [1] }, { nowMs, inboundAtMs: nowMs });
  };
  assert.deepEqual(await reply({}), { kind: 'clarify' }, 'a queued but unsent digest cannot bind bare numbers');
  assert.deepEqual(await reply({ messageRef: 'sent', sentAtMs: nowMs + 1 }), { kind: 'clarify' }, 'dispatch after inbound is too late');
  for (const proof of [{ messageRef: 'sent', sentAtMs: nowMs }, { deliveredAtMs: nowMs - 1 }]) {
    const result = await reply(proof);
    assert.equal(result.kind, 'result', 'dispatch or delivery proof permits binding (missing allocation is then refused)');
  }
  stored.set(`sanad_conversations/${convId}`, { subjectId: 'subject', transport: 'sim', state: { owner: 'sanad', stage: 'active', paid: {}, consent: {} } });
  assert.equal((await reply({ deliveredAtMs: nowMs - 1 })).kind, 'result', 'sim commit records delivery proof too');
}
dispatchProofCases().catch(error => { console.error(error); process.exitCode = 1; });
