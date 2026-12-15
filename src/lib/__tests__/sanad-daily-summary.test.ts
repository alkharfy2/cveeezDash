import './sanad-test-guard';
import { suppressionReadIds, suppressionWriteId, suppressionApplies, suppressionCustomerKey } from '../sanad/alloc/keys';
import assert from 'node:assert/strict';
import { bounceReport, outcomeReport } from '../sanad/funnel/grammar';
import { BOUNCE_OR_DIGEST, BOUNCE_SUMMARY_CLARIFY, summaryTextAr, bounceClarifyAr, BOUNCE_CONFIRMED, DIGEST_CLOSED, digestReplyAr } from '../sanad/funnel/copy';
import { digestItem } from '../sanad/daily/store';
import { lastWorkingDayOfWeek, weekStartYmd } from '../sanad/daily/summary-store';
import { cairoAt } from '../sanad/alloc/config';
import { businessYmd } from '../tz';
import { DEFAULT_DAILY_CONFIG, parseDailyConfig } from '../sanad/daily/config';
import type { Summary } from '../sanad/daily/types';
import type { Allocation } from '../sanad/alloc/types';
import { DailyMemory } from './sanad-daily-memory';
import { runSummaries } from '../sanad/daily/summary';
import { replyToDaily } from '../sanad/daily/replies';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { initialFunnelState } from '../sanad/funnel/engine';
import { kitSubmissionReplyAr, KIT_SUBMISSION_AMBIGUOUS } from '../sanad/funnel/copy';

assert.equal(DEFAULT_DAILY_CONFIG.enabled, false);
assert.equal(DEFAULT_DAILY_CONFIG.summaryUntilLocal, '21:00');
for (const raw of [{ summaryAtLocal: '21:00' }, { summaryUntilLocal: '18:59' }, { summaryUntilLocal: '9:00' }]) assert.equal(parseDailyConfig(raw).ok, false);
for (const phrase of ['الإيميل رجع', 'الايميل رجع', 'الميل رجع', 'رجعلي الإيميل', 'جالي إن الإيميل مارحش', 'bounce']) {
  assert.deepEqual(bounceReport(phrase), { n: null });
  for (const digit of ['2', '٢', '۲']) {
    assert.deepEqual(bounceReport(`${phrase} ${digit}`), { n: 2 });
    assert.deepEqual(bounceReport(`${phrase} رقم ${digit}`), { n: 2 });
  }
}
assert.deepEqual(bounceReport('رقم ٢ رجع'), { n: 2 });
assert.deepEqual(bounceReport('إلإيمـيل رَجَع ۲'), { n: 2 });
assert.deepEqual(bounceReport('رجعلى الايميل ٢'), { n: 2 });
for (const text of ['هرجع', 'رجعت البيت', 'الإيميل هرجعله', 'الايميل رجعت البيت', 'bounceback', 'لا الإيميل رجع', 'رقم 2 رجعت', 'الايميل رجع 2 3', 'bounce 0']) assert.equal(bounceReport(text), null);
for (const text of ['2 5', '٢، ٥', '۲ و ۵']) assert.deepEqual(outcomeReport(text), { kind: 'called', numbers: [2, 5], explicit: false });
assert.deepEqual(outcomeReport('رقم ٢ كلموني'), { kind: 'called', numbers: [2], explicit: true });
// «اه 2» also reads as "yes, job 2" while a digest is open: it follows the bare-number rule, never explicit.
for (const text of ['اه 2', 'ايوه ٢']) assert.deepEqual(outcomeReport(text), { kind: 'called', numbers: [2], explicit: false });
for (const text of ['انترفيو ٢', 'مقابلة 2', 'عندي مقابلة من ۲']) assert.deepEqual(outcomeReport(text), { kind: 'interview', numbers: [2], explicit: true });
for (const text of ['محدش', 'لا', 'لسه']) assert.equal(outcomeReport(text)?.kind, 'none');
// Test holds are isolated; only admin-confirmed live blocks cover both scopes.
assert.equal(suppressionWriteId('live', 'k'), 'k'); assert.equal(suppressionWriteId('test', 'k'), 'test__k');
assert.deepEqual(suppressionReadIds('live', 'k'), ['k']); assert.deepEqual(suppressionReadIds('test', 'k'), ['k', 'test__k']);
const pending = { status: 'pending', customerKeys: [suppressionCustomerKey('live', 'reporter')] };
assert(BOUNCE_CONFIRMED.includes('عندك')); assert(BOUNCE_CONFIRMED.includes('مراجعة الفريق'));
assert(!BOUNCE_CONFIRMED.includes('لكل العملاء'));
assert.equal(suppressionApplies(pending, 'live', 'reporter'), true);
assert.equal(suppressionApplies(pending, 'live', 'other'), false);
assert.equal(suppressionApplies(pending, 'test', 'reporter'), false);
for (const scope of ['live', 'test'] as const) {
  assert.equal(suppressionApplies({ ...pending, status: 'confirmed' }, scope, 'other'), true);
  assert.equal(suppressionApplies({ ...pending, status: 'released' }, scope, 'reporter'), false);
  assert.equal(suppressionApplies({}, scope, 'other'), false);
}
for (const text of ['انترفيو', 'عندي مقابلة', '2 5 ابعت', 'يمكن 2', 'المقابله صعبة', 'كله']) assert.equal(outcomeReport(text), null);

const a = { allocId: 'private_alloc', applicationId: 'private_app', channel: 'email' } as Allocation;
const display = digestItem(a, { title: 'محاسب', employerName: 'اسم مخفي' }, 1, true);
const item = { n: display.n, allocId: a.allocId, applicationId: a.applicationId, title: display.title, employerLabel: display.employerLabel };
const summary: Summary = { convId: 'private_conv', subjectId: 'private_subject', ymd: '2026-11-26', createdAtMs: 1,
  status: 'built', sent: [item], unanswered: 2, kits: [{ ...item, fileId: 'private_file', contentHash: 'private_hash', coverText: 'cover', applyUrl: 'https://example.test' }],
  weekly: { emailsSent: 3, kitsDelivered: 1, asked: [item] }, offers: [], extras: ['معلومة إضافية'] };
const text = summaryTextAr(summary);
for (const wanted of ['1. محاسب — جهة سرية', '2 وظيفة', '3 إيميل', '1 ملف', 'حد كلمك؟', 'معلومة إضافية']) assert(text.includes(wanted));
for (const forbidden of ['private_', 'اسم مخفي', 'cover', 'https:', 'وظيفة مضمونة']) assert(!text.includes(forbidden));
const testNotice = '🧪 دي إيميلات اختبار: اتبعتت لصندوق فريق سند، مش للشركات.';
assert(!text.includes('🧪'), 'live and legacy summaries have no test notice');
const scopedSummaries: Summary[] = [
  { ...summary, sent: [{ ...item, test: true as const }], kits: summary.kits.map(kit => ({ ...kit, test: true as const })) },
  { ...summary, sent: [item, { ...item, n: 2, test: true as const }] },
  { ...summary, kits: summary.kits.map(kit => ({ ...kit, test: true as const })) },
];
for (const scoped of scopedSummaries) {
  const live = { ...scoped, sent: scoped.sent.map(({ test: _test, ...sent }) => sent),
    kits: scoped.kits.map(({ test: _test, ...kit }) => kit) };
  assert.equal(summaryTextAr(scoped), summaryTextAr(live) + '\n' + testNotice,
    'test and mixed summaries append exactly one notice after the unchanged content');
}
const kitsOnly = { ...summary, sent: [], kits: summary.kits.map(kit => ({ ...kit, test: true as const })) };
assert.equal(summaryTextAr(kitsOnly), summaryTextAr({ ...summary, sent: [] }), 'test kits alone do not claim that emails were sent');
// Shared number 1 keeps distinct email, kit and weekly list contexts and reply instructions.
{
  const email = { ...item, title: 'محاسب إيميل' };
  const kit = { ...summary.kits[0], allocId: 'private_kit_alloc', applicationId: 'private_kit_app', title: 'محاسب موقع' };
  const numberedText = summaryTextAr({ ...summary, sent: [email], kits: [kit],
    weekly: { emailsSent: 1, kitsDelivered: 1, asked: [email, { ...kit, n: 2 }] } });
  assert(numberedText.includes('قائمة الإيميلات اللي اتبعتت:\nاتبعت 1 إيميل:\n1. محاسب إيميل — جهة سرية\nلو إيميل رجع، ابعت «الإيميل رجع 1» برقم الوظيفة من قائمة الإيميلات اللي اتبعتت.'));
  assert(numberedText.includes('قائمة ملفات التقديم:\nمعاك 1 ملف تقديم، ابعتهم بنفسك من الروابط اللي معاهم.\n1. محاسب موقع — جهة سرية\nلما تقدّم بنفسك، ابعت «قدّمت 1» برقم الوظيفة من قائمة ملفات التقديم.'));
  assert(numberedText.includes('قائمة متابعة الأسبوع:\n1. محاسب إيميل — جهة سرية\n2. محاسب موقع — جهة سرية\nحد كلمك؟ ابعت الأرقام من قائمة متابعة الأسبوع (مثلاً 2 5)، أو «انترفيو 2» برقم الوظيفة من قائمة متابعة الأسبوع لو عندك مقابلة، أو «محدش».'));
}
assert(bounceClarifyAr([item]).includes('1. محاسب — جهة سرية'));
assert.equal(digestReplyAr({ kind: 'closed' }), DIGEST_CLOSED);
for (const [time, expected] of [['20:30', '8:30 بالليل'], ['12:00', '12 الضهر'], ['00:05', '12:05 بالليل']]) {
  const configured = parseDailyConfig({ summaryAtLocal: time });
  assert(configured.ok);
  assert.equal(digestReplyAr({ kind: 'result', approved: [1], awaitingReview: [], refused: [], declined: false,
    summaryAtLocal: configured.config.summaryAtLocal }), `تمام ✅ هقدّم على: 1. هبعتلك ملخص الساعة ${expected}.`,
    `approval reply shows configured summary time ${time}`);
}
assert.equal(weekStartYmd('2026-11-26'), '2026-11-22');
for (const day of ['2026-11-26', '2026-04-23', '2026-04-30', '2026-10-29', '2026-11-05']) {
  assert(lastWorkingDayOfWeek(day, new Set()));
  assert.equal(businessYmd(cairoAt(day, '19:00')), day);
}
assert(!lastWorkingDayOfWeek('2026-11-25', new Set()));
assert(lastWorkingDayOfWeek('2026-11-25', new Set(['2026-11-26'])));
assert(lastWorkingDayOfWeek('2026-11-24', new Set(['2026-11-25', '2026-11-26'])));
for (const day of ['2026-11-27', '2026-11-28', '2026-11-26']) assert(!lastWorkingDayOfWeek(day, new Set(['2026-11-26'])));
assert.equal(cairoAt('2026-04-23', '19:00') - Date.parse('2026-04-23T17:00:00Z'), 0);
assert.equal(cairoAt('2026-04-30', '19:00') - Date.parse('2026-04-30T16:00:00Z'), 0);
assert.equal(cairoAt('2026-10-29', '19:00') - Date.parse('2026-10-29T16:00:00Z'), 0);
assert.equal(cairoAt('2026-11-05', '19:00') - Date.parse('2026-11-05T17:00:00Z'), 0);
console.log('✓ summary config/copy, bounce and outcome grammar, Cairo weekly holidays and DST');

async function immediateKitCases() {
  const convId = 'immediate_unit', subjectId = 'subject', ymd = '2026-12-02', nowMs = cairoAt(ymd, '19:00');
  const state = { ...initialFunnelState({ nowMs }), stage: 'active', owner: 'sanad', paid: {}, consent: {} };
  const todayItem = { n: 1, allocId: 'today', applicationId: 'today_v1', channel: 'kit', contentHash: 'hash', title: 'Today', employerLabel: 'Employer', city: null };
  const oldItem = { ...todayItem, allocId: 'older', applicationId: 'older_v1', title: 'Yesterday' };
  const fixture = () => {
    const store = new DailyMemory();
    store.seed('sanad_config/daily', { enabled: true });
    store.seed(`sanad_conversations/${convId}`, { convId, subjectId, transport: 'gateway', state });
    store.seed(`sanad_digests/${convId}_${ymd}`, { convId, subjectId, ymd, status: 'built', items: [todayItem],
      createdAtMs: nowMs - 10000, turnCommittedAtMs: nowMs - 9000, deliveredAtMs: nowMs - 8000,
      kitRefs: { pdf_ref: 'today_v1', cover_ref: 'today_v1' } });
    for (const item of [todayItem, oldItem]) store.seed(`sanad_allocations/${item.allocId}`, { ...item, convId,
      state: 'delivered', scope: 'live', digestYmd: ymd, approvedAtMs: nowMs - 7000, deliveredAtMs: nowMs - 6000 });
    store.seed(`sanad_summaries/${convId}_2026-12-01`, { convId, subjectId, ymd: '2026-12-01', status: 'built',
      createdAtMs: nowMs - 86_400_000, turnCommittedAtMs: nowMs - 86_400_000, deliveredAtMs: nowMs - 86_400_000,
      kits: [oldItem], sent: [], weekly: null, offers: [], extras: [] });
    store.seed('sanad_outbox/immediate', { convId, kitApplicationId: 'today_v1', status: 'sent', sentAtMs: nowMs - 6000 });
    return store;
  };
  const opts = { nowMs, inboundAtMs: nowMs, inboundId: 'bounce' };
  {
    const store = fixture(), path = `sanad_conversations/${convId}`;
    const pending = { subjectId, summaryId: convId + '_2026-12-01', atMs: nowMs - 11_000_000, sentAtMs: nowMs - 10_000_000 };
    store.write(path, { bounceClarify: pending }, true);
    store.write(`sanad_digests/${convId}_${ymd}`, { deliveredAtMs: nowMs - 10_500_000, messageRef: 'digest' }, true);
    assert.equal(await replyToDaily(store.db, convId, '٢', opts), BOUNCE_OR_DIGEST);
    assert.deepEqual(store.docs.get(path)?.bounceClarify, pending);
    assert.equal(await replyToDaily(store.db, convId, '2', { ...opts, quotedRef: 'digest' }), null);
    store.write(`sanad_digests/${convId}_${ymd}`, { deliveredAtMs: nowMs - 5000 }, true);
    assert.equal(await replyToDaily(store.db, convId, '2', opts), null);
  }
  {
    const store = fixture();
    for (const [day, item, age] of [['2026-12-01', todayItem, 1], ['2026-11-30', oldItem, 2]] as const) {
      const time = nowMs - age * 86_400_000;
      store.seed(`sanad_summaries/${convId}_${day}`, { convId, subjectId, ymd: day, messageRef: day, status: 'built',
        createdAtMs: time, turnCommittedAtMs: time, deliveredAtMs: time, sent: [item], weekly: null });
      store.write('sanad_allocations/' + item.allocId, { state: 'consumed', consumedAtMs: time, channel: 'email', inboxKey: day }, true);
    }
    const report = (quotedRef: string) => replyToDaily(store.db, convId, 'الإيميل رجع 1', { ...opts, quotedRef });
    assert.equal(await report('unknown'), BOUNCE_SUMMARY_CLARIFY);
    const oldPath = `sanad_summaries/${convId}_2026-11-30`;
    for (const patch of [{ subjectId: 'previous' }, { deliveredAtMs: undefined }]) {
      const original = store.docs.get(oldPath)!;
      store.write(oldPath, patch, true);
      assert.equal(await report('2026-11-30'), BOUNCE_SUMMARY_CLARIFY);
      store.seed(oldPath, original);
    }
    assert(!store.docs.get('sanad_allocations/older')?.bounce);
    assert(!store.docs.get('sanad_allocations/today')?.bounce);
    assert.equal(await replyToDaily(store.db, convId, 'الإيميل رجع', { ...opts, quotedRef: '2026-11-30' }),
      bounceClarifyAr([oldItem]));
    assert.equal((store.docs.get(`sanad_conversations/${convId}`)?.bounceClarify as { summaryId: string }).summaryId,
      convId + '_2026-11-30');
    assert.equal(await report('2026-11-30'), BOUNCE_CONFIRMED);
    assert(store.docs.get('sanad_allocations/older')?.bounce);
    assert(!store.docs.get('sanad_allocations/today')?.bounce);
    store.write(oldPath, { createdAtMs: nowMs - 8 * 86_400_000 }, true);
    assert.equal(await report('2026-11-30'), BOUNCE_SUMMARY_CLARIFY);
  }
  // Stage 3 #4: quotes bind directly even when immediate and summary numbers collide.
  for (const [text, quotedRef] of [['قدّمت 1', 'pdf_ref'], ['قدّمت', 'cover_ref']] as const) {
    const store = fixture();
    assert.equal(await replyToDaily(store.db, convId, text, { nowMs, inboundAtMs: nowMs, inboundId: 'report', ...(quotedRef ? { quotedRef } : {}) }),
      kitSubmissionReplyAr(1, 'recorded'));
    assert.equal(store.docs.get('sanad_allocations/today')?.submission !== undefined, true);
    assert.equal(store.docs.get('sanad_allocations/older')?.submission, undefined);
  }
  {
    const store = fixture();
    assert.equal(await replyToDaily(store.db, convId, 'قدّمت 1', { nowMs, inboundAtMs: nowMs, inboundId: 'ambiguous' }),
      KIT_SUBMISSION_AMBIGUOUS);
    for (const id of ['today', 'older']) assert.equal(store.docs.get(`sanad_allocations/${id}`)?.submission, undefined);
  }
  // A summary-only delivery uses its summary number, never its digest number.
  for (const n of [1, 2]) {
    for (const outbox of [undefined, { status: 'sent', sentAtMs: nowMs - 6000 }, { status: 'needs_review', kitDeliveryAtMs: nowMs - 6000 }]) {
      const store = fixture();
      store.docs.delete('sanad_outbox/immediate');
      const summaryId = `${convId}_2026-12-01`;
      store.docs.get(`sanad_summaries/${summaryId}`)!.kits = [{ ...todayItem, n: 2 }];
      if (outbox) store.seed('sanad_outbox/summary', { convId, kitApplicationId: todayItem.applicationId, summaryId, ...outbox });
      assert.equal(await replyToDaily(store.db, convId, `قدّمت ${n}`, { nowMs, inboundAtMs: nowMs, inboundId: `summary_${n}` }),
        kitSubmissionReplyAr(n, n === 2 ? 'recorded' : 'not_found'));
      assert.equal(store.docs.get('sanad_allocations/today')?.submission !== undefined, n === 2);
      assert.equal(store.docs.get('sanad_allocations/older')?.submission, undefined);
    }
  }
  {
    const store = fixture(); store.docs.delete(`sanad_summaries/${convId}_2026-12-01`);
    assert.equal(await replyToDaily(store.db, convId, 'قدّمت 1', { nowMs, inboundAtMs: nowMs, inboundId: 'immediate_only' }),
      kitSubmissionReplyAr(1, 'recorded'));
    assert.equal(store.docs.get('sanad_allocations/today')?.submission !== undefined, true);
  }
  {
    const store = fixture(); store.docs.get('sanad_allocations/today')!.state = 'reserved';
    await replyToDaily(store.db, convId, 'قدّمت 1', { nowMs, inboundAtMs: nowMs, inboundId: 'before_ack' });
    assert.equal(store.docs.get('sanad_allocations/older')?.submission, undefined, 'a sent immediate kit awaiting ack never falls back to an older job');
  }
  // Stage 3 #5: every existing delivery claim excludes the kit from the evening build.
  for (const claim of [{ status: 'queued' }, { status: 'sending' }, { status: 'sent' }, { status: 'dry_run' },
    { status: 'needs_review', kitDeliveryPending: true }]) {
    const store = fixture(); store.docs.delete(`sanad_summaries/${convId}_2026-12-01`);
    store.docs.get('sanad_allocations/today')!.state = 'reserved';
    store.docs.get('sanad_allocations/today')!.deliveredAtMs = null;
    store.seed('sanad_outbox/immediate', { convId, kitApplicationId: 'today_v1', ...claim });
    store.seed(`sanad_subscriptions/${convId}`, { status: 'active' });
    const record = { applicationId: 'today_v1', convId, subjectId, channel: 'kit', status: 'ready', contentHash: 'hash',
      approval: { contentHash: 'hash' }, cv: { fileId: 'file' }, kit: { cover: { text: 'cover' }, applyUrl: 'https://example.test' } };
    store.seed('sanad_tailored/today_v1', record);
    let prepared = 0;
    await runSummaries({ db: store.db, blobStore: memoryBlobStore(), runtime: { enabled: true, killed: false, dryRun: true },
      prepare: async () => { prepared++; return record as never; }, extras: async () => [] }, { nowMs, holidays: new Set() });
    assert.deepEqual(store.docs.get(`sanad_summaries/${convId}_${ymd}`)?.kits, [], JSON.stringify(claim));
    assert.equal(prepared, 0, 'an existing delivery claim needs no second preparation');
  }
}
immediateKitCases().catch(error => { console.error(error); process.exitCode = 1; });
