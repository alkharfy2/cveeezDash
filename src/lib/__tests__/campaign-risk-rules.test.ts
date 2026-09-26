/**
 * قواعد «خطر الحظر» في حملات البوابة.
 *
 * Run: npx tsx src/lib/__tests__/campaign-risk-rules.test.ts
 *
 * الأرقام هنا **حقيقية** — من حملة «سيرتك قدّامك قبل ما تدفع» (9–19 سبتمبر
 * 2026) اللي انتهت بخروج 501 و63 من واتساب. الاختبار الأهم: القواعد لازم كانت
 * تنوّر أحمر على 501 و38 **قبل** ما واتساب يطردهم، ومايوقفوش حملة سليمة بالصدفة.
 */

import assert from 'node:assert';
import {
  numberRiskFlags, settingsRiskFlags, autoHaltReason, worstLevel, numberStatsKey, statsDelta,
} from '../gateway/campaign-risk-rules';
import type { CampaignNumberStats } from '../types/gateway-campaigns';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const S = (label: string, sent: number, replied: number, delivered: number, undelivered: number, stops = 0): CampaignNumberStats =>
  ({ label, sent, replied, delivered, undelivered, stops });

// القياس الفعلي لكل رقم (26 سبتمبر، من المستلمين)
const REAL = {
  n501: S('501', 280, 0, 220, 29),
  n38: S('38', 269, 2, 203, 23),
  n99: S('99', 293, 8, 165, 5),
  n63: S('63', 272, 14, 220, 5),
};

console.log('\n── المؤشر على داتا سبتمبر ──');
ok('501 (اتطرد من واتساب) = أحمر', () => {
  const f = numberRiskFlags(REAL.n501, { status: 'WORKING' });
  assert.strictEqual(worstLevel(f), 'danger');
  assert.ok(f.some((x) => x.code === 'low_replies' && x.level === 'danger'));
  assert.ok(f.some((x) => x.code === 'undelivered' && x.level === 'danger'));
});
ok('38 (0.7% ردود، 10% بلوك) = أحمر', () => {
  assert.strictEqual(worstLevel(numberRiskFlags(REAL.n38, { status: 'WORKING' })), 'danger');
});
ok('99 (2.7% ردود، 2.9% بلوك) = برتقالي مش أحمر', () => {
  assert.strictEqual(worstLevel(numberRiskFlags(REAL.n99, { status: 'WORKING' })), 'watch');
});
ok('63 (5% ردود، 2.2% بلوك) = أخضر على الأرقام لوحدها', () => {
  assert.strictEqual(worstLevel(numberRiskFlags(REAL.n63, { status: 'WORKING' })), 'ok');
});
ok('رقم خارج واتساب = أحمر مهما كانت أرقامه', () => {
  assert.strictEqual(worstLevel(numberRiskFlags(REAL.n63, { status: 'SCAN_QR_CODE' })), 'danger');
});
ok('عيّنة صغيرة مابتحكمش (10 رسايل صفر رد)', () => {
  assert.strictEqual(worstLevel(numberRiskFlags(S('x', 10, 0, 8, 2))), 'ok');
});
ok('حِمل آلي عالي النهارده = برتقالي', () => {
  const f = numberRiskFlags(undefined, { status: 'WORKING', todayAutomatedSends: 75 });
  assert.ok(f.some((x) => x.code === 'heavy_day'));
});

console.log('\n── الإيقاف التلقائي (من آخر استئناف) ──');
ok('بدون خط أساس: 501 كان هيوقف الحملة', () => {
  const r = autoHaltReason({ [numberStatsKey('501')]: REAL.n501 }, {});
  assert.ok(r && r.includes('501'));
});
ok('الأرقام السليمة مابتوقفش الحملة', () => {
  const r = autoHaltReason({ [numberStatsKey('99')]: REAL.n99, [numberStatsKey('63')]: REAL.n63 }, {});
  assert.strictEqual(r, null);
});
ok('بعد الاستئناف: التاريخ القديم مايوقفش تاني (غير لو اتراكم دليل جديد)', () => {
  const key = numberStatsKey('501');
  const baseline = { [key]: REAL.n501 };
  assert.strictEqual(autoHaltReason({ [key]: REAL.n501 }, baseline), null);
  // 45 فحص جديد، 6 منهم مـوصلتش (13%) → يوقف
  const after = S('501', 280, 0, 220 + 39, 29 + 6);
  assert.ok(autoHaltReason({ [key]: after }, baseline));
});
ok('120 رسالة جديدة من غير ولا رد = إيقاف، 119 لأ', () => {
  const key = numberStatsKey('38');
  assert.strictEqual(autoHaltReason({ [key]: S('38', 119, 0, 0, 0) }, {}), null);
  assert.ok(autoHaltReason({ [key]: S('38', 120, 0, 0, 0) }, {}));
});
ok('«قف» ≥ 3 و ≥ 2% = إيقاف', () => {
  const key = numberStatsKey('99');
  assert.ok(autoHaltReason({ [key]: S('99', 100, 5, 0, 0, 3) }, {}));
  assert.strictEqual(autoHaltReason({ [key]: S('99', 200, 5, 0, 0, 3) }, {}), null); // 1.5%
});
ok('3 من 40 مـوصلتش (7.5%) مايوقفش — تذبذب طبيعي', () => {
  const key = numberStatsKey('63');
  assert.strictEqual(autoHaltReason({ [key]: S('63', 50, 3, 37, 3) }, {}), null);
});
ok('statsDelta مابيطلعش سالب', () => {
  const d = statsDelta(S('a', 5, 1, 1, 0), S('a', 10, 2, 2, 1));
  assert.deepStrictEqual(d, { sent: 0, replied: 0, delivered: 0, undelivered: 0, stops: 0 });
});

console.log('\n── مفتاح العدّاد ──');
ok('مفتاح آمن كمسار حقل Firestore', () => {
  assert.strictEqual(numberStatsKey('38'), 'n_38');
  assert.strictEqual(numberStatsKey('gw_cveeez_c26e4851'), 'n_gw_cveeez_c26e4851');
  assert.ok(!numberStatsKey('a.b/c').includes('.'));
  assert.strictEqual(numberStatsKey(''), 'n_unknown');
});

console.log('\n── فحص الإعدادات ──');
const longText = 'عرض '.repeat(120);
ok('إعدادات حملة سبتمبر (7–24، 450 حرف) = أحمر على الساعات', () => {
  const f = settingsRiskFlags({
    pacing: { perNumberDailyCap: 120, perNumberMinGapSec: 1800, allowedHours: { start: 7, end: 24 } },
    variants: [{ text: longText, buttons: ['أ', 'ب', 'ج'] }, { text: 'ب', buttons: [] }],
    source: 'gateway',
  });
  assert.ok(f.some((x) => x.code === 'night_hours' && x.level === 'danger'));
  assert.ok(f.some((x) => x.code === 'long_message'));
  // السقف 120 بس فجوة الرقم 30د في 17 ساعة = 34/يوم فعليًا → مش «حِمل بوت»
  assert.ok(!f.some((x) => x.code === 'volume' && x.level === 'danger'));
});
ok('الإعدادات الافتراضية (10–21، 30/يوم، رسالة قصيرة، عرضين) = نضيفة', () => {
  const f = settingsRiskFlags({
    pacing: { perNumberDailyCap: 30, perNumberMinGapSec: 1800, allowedHours: { start: 10, end: 21 } },
    variants: [{ text: 'أهلاً، عندنا عرض جديد تحب أبعتلك تفاصيله؟', buttons: ['أيوه', 'لأ'] }, { text: 'إزيك؟ نزل عرض جديد', buttons: [] }],
    source: 'gateway',
  });
  assert.strictEqual(f.length, 0, JSON.stringify(f));
});
ok('فجوة 5 دقايق + سقف 120 = حِمل بوت (أحمر)', () => {
  const f = settingsRiskFlags({
    pacing: { perNumberDailyCap: 120, perNumberMinGapSec: 300, allowedHours: { start: 10, end: 21 } },
    variants: [{ text: '[أ|ب]', buttons: [] }],
  });
  assert.ok(f.some((x) => x.code === 'volume' && x.level === 'danger'));
});
ok('رسايل أولى = أحمر دايمًا', () => {
  const f = settingsRiskFlags({
    pacing: { perNumberDailyCap: 30, perNumberMinGapSec: 1800, allowedHours: { start: 10, end: 21 } },
    variants: [{ text: '[أ|ب]', buttons: [] }],
    source: 'official_first_contact',
  });
  assert.strictEqual(worstLevel(f), 'danger');
});
ok('رابط في النص = تحذير', () => {
  const f = settingsRiskFlags({
    pacing: { perNumberDailyCap: 30, perNumberMinGapSec: 1800, allowedHours: { start: 10, end: 21 } },
    variants: [{ text: '[أ|ب] https://cveeez.net', buttons: [] }],
  });
  assert.ok(f.some((x) => x.code === 'links'));
});

console.log(`\n${passed} passed\n`);
