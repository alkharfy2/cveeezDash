/**
 * Unit tests for the two calculations that turn behaviour into money:
 * the tiered commission and the attendance deduction ladder.
 *
 * Run: npx tsx src/lib/__tests__/attendance-money.test.ts
 * (Project has no test runner configured; these are assertion-based scripts.)
 *
 * These are the highest-consequence numbers in the feature — they land in a real
 * person's pay. Every case below is an owner decision restated as an assertion,
 * so a future "harmless" refactor that changes the policy fails loudly here
 * instead of quietly in someone's salary.
 */

import assert from 'node:assert';
import { computeTieredCommission, computeSlabCommission, getMonthModel, SLAB_COMMISSION_FROM_YM } from '../payroll';
import {
  DEFAULT_ATTENDANCE_SETTINGS,
  lateDeductionDays,
  absentDeductionDays,
  hoursShortfallDeductionDays,
  lateBankableMinutes,
  verifyLocation,
  mergeAttendanceSettings,
  type AttendanceSettings,
} from '../attendance/settings-types';
import { computeMonthDeductions, payableDaysInMonth, dayValue } from '../attendance/deductions';

const S = DEFAULT_ATTENDANCE_SETTINGS;
let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

// ── عمولة الشرايح (النظام الحالي — سبتمبر 2026) ──────────────────────────────
// جدول المالك: <25 = 0% · 25–39 = 1% · 40–54 = 2% · 55–69 = 3% · 70–84 = 4%
//              85–99 = 5% · 100–114 = 6% · 115+ = 7% (السقف)
console.log('\nعمولة الشرايح (نسبة واحدة على الشهر كله حسب عدد التاسكات)');

ok('أقل من 25 تاسك = مفيش عمولة', () => {
  const r = computeSlabCommission(Array(24).fill(400), S.commissionTiers);
  assert.strictEqual(r.commission, 0);
  assert.strictEqual(r.freeTasks, 24);
});

ok('التاسك رقم 25 بيفعّل 1% على المبلغ **كله** مش على التاسك الأخير', () => {
  const r = computeSlabCommission(Array(25).fill(400), S.commissionTiers);
  // 25 × 400 = 10,000 صافي → 1% = 100 (مش 4 ج على تاسك واحد)
  assert.strictEqual(Math.round(r.commission), 100);
  assert.strictEqual(r.topPercent, 1);
});

ok('الفرق بين الشرايح والتصاعدي حقيقي مش تقريبي', () => {
  const net = Array(60).fill(400); // 60 تاسك × 400 = 24,000
  const slab = computeSlabCommission(net, S.commissionTiers).commission;
  const prog = computeTieredCommission(net, S.commissionTiers).commission;
  assert.strictEqual(Math.round(slab), 720); // 24,000 × 3%
  assert.ok(prog < slab, 'التصاعدي لازم يطلع أقل — كل تاسك بنسبة شريحته الأدنى');
});

ok('⚠️ الحافة الحادة عند حد الشريحة موثّقة — تاسك واحد بيغيّر الشهر كله', () => {
  const at114 = computeSlabCommission(Array(114).fill(350), S.commissionTiers).commission;
  const at115 = computeSlabCommission(Array(115).fill(350), S.commissionTiers).commission;
  assert.strictEqual(Math.round(at114), 2394); // 39,900 × 6%
  assert.strictEqual(Math.round(at115), 2818); // 40,250 × 7%
  // التاسك رقم 115 لوحده قيمته 424 ج. الرقم ده مش غلط — هو نتيجة قرار المالك،
  // ومكتوب هنا عشان أي حد يقرا الكود يعرف إن الحافز ده مقصود ومحتاج حراسة على
  // مستوى «إيه اللي بيتعدّ تاسك» (countsAsRevenue)، مش على مستوى المعادلة.
  assert.ok(at115 - at114 > 400);
});

ok('السقف 7% — 130 تاسك أو 500 تاسك نفس النسبة', () => {
  const at130 = computeSlabCommission(Array(130).fill(100), S.commissionTiers);
  const at500 = computeSlabCommission(Array(500).fill(100), S.commissionTiers);
  assert.strictEqual(at130.topPercent, 7);
  assert.strictEqual(at500.topPercent, 7);
});

ok('صافي الربح السالب بيتحسب صفر مش بيقلّل الأساس', () => {
  const r = computeSlabCommission([...Array(24).fill(1000), -50_000], S.commissionTiers);
  assert.strictEqual(Math.round(r.commission), 240); // 24,000 × 1% — السالب اتصفّر
});

ok('مجموع تفصيل الشرايح = إجمالي العمولة', () => {
  const r = computeSlabCommission(Array(90).fill(333), S.commissionTiers);
  const sum = r.breakdown.reduce((s, b) => s + b.amount, 0);
  assert.ok(Math.abs(sum - r.commission) < 0.001);
});

ok('الشهور قبل سبتمبر 2026 ممنوعة من الشرايح (مرتب اتدفع ما يتغيّرش)', () => {
  assert.strictEqual(getMonthModel(2026, 8).slabCommissionAllowed, false);
  assert.strictEqual(getMonthModel(2026, 9).slabCommissionAllowed, true);
  assert.strictEqual(SLAB_COMMISSION_FROM_YM, 2026 * 12 + 9);
});

// ── سلّم التأخير ─────────────────────────────────────────────────────────────
console.log('\nسلّم التأخير');

// شيفت 9:00 → السماح 20 دقيقة (9:20)، وبعده السلّم:
//   31–60 (9:31–10:00) ربع · 61–120 (10:01–11:00) نص · 121+ (بعد 11:00) يوم
ok('لحد 9:20 مفيش خصم خالص', () => {
  assert.strictEqual(lateDeductionDays(0, S), 0);
  assert.strictEqual(lateDeductionDays(20, S), 0);
});

ok('حدود الشرائح بالظبط: 30 صفر / 31 ربع / 60 ربع / 61 نص / 120 نص / 121 يوم', () => {
  // 21–30 مالهاش خصم مباشر — دي منطقة البنك الشهري (تحت). السلّم بيبدأ من 31.
  assert.strictEqual(lateDeductionDays(30, S), 0);
  assert.strictEqual(lateDeductionDays(31, S), 0.25);
  assert.strictEqual(lateDeductionDays(60, S), 0.25);
  assert.strictEqual(lateDeductionDays(61, S), 0.5);
  assert.strictEqual(lateDeductionDays(120, S), 0.5);
  assert.strictEqual(lateDeductionDays(121, S), 1);
  assert.strictEqual(lateDeductionDays(600, S), 1);
});

ok('حد قفل التسجيل أكبر من آخر شريحة — «يوم كامل» لازم تكون قابلة للحدوث', () => {
  // لو الحدين اتساووا (زي ما كانوا 120/120)، اللي بييجي 11:05 كان بيتقفل عليه
  // التسجيل ويتحسب غياب بيومين بدل يوم واحد، وشريحة الـ121 ما كانتش هتشتغل أبداً.
  const lastTier = S.lateTiers[S.lateTiers.length - 1].fromMinutes;
  assert.ok(S.lateCutoffMinutes > lastTier, `القفل (${S.lateCutoffMinutes}) لازم > آخر شريحة (${lastTier})`);
});

ok('الغياب: يومين للأول والتاني، و4 أيام من التالت وطالع', () => {
  assert.strictEqual(absentDeductionDays(0, S), 2); // الغياب رقم 1
  assert.strictEqual(absentDeductionDays(1, S), 2); // الغياب رقم 2
  assert.strictEqual(absentDeductionDays(2, S), 4); // الغياب رقم 3
  assert.strictEqual(absentDeductionDays(7, S), 4); // وأي غياب بعده
});

ok('مستند محفوظ قديم بيترحّل لسلّم درجتين بنفس معناه — مش بيتفرض عليه الجديد', () => {
  const legacy = mergeAttendanceSettings({ absentFirstDays: 1, absentRepeatDays: 3 });
  assert.strictEqual(absentDeductionDays(0, legacy), 1);
  assert.strictEqual(absentDeductionDays(1, legacy), 3);
  assert.strictEqual(absentDeductionDays(9, legacy), 3);
});

// ── بنك التأخير الشهري ───────────────────────────────────────────────────────
console.log('\nبنك التأخير الشهري (60 دقيقة، نطاق 21–30)');

ok('التأخير جوّه السماح مبياكلش من الرصيد', () => {
  assert.strictEqual(lateBankableMinutes(20, S), 0);
});

ok('21–30 دقيقة بتاكل الزيادة على السماح بس', () => {
  assert.strictEqual(lateBankableMinutes(21, S), 1);
  assert.strictEqual(lateBankableMinutes(30, S), 10);
});

ok('التأخير الكبير مبياكلش من الرصيد — بيتخصم فوراً', () => {
  // لو كان بياكل، تأخير واحد ساعتين كان هيبلع رصيد الشهر كله ويحوّل
  // السماح لعقوبة مستخبية على باقي الشهر.
  assert.strictEqual(lateBankableMinutes(31, S), 0);
  assert.strictEqual(lateBankableMinutes(120, S), 0);
});

ok('نقص الساعات: سماح نص ساعة، والنقص الكامل يوم واحد بحد أقصى', () => {
  assert.strictEqual(hoursShortfallDeductionDays(6 * 60, 6, S), 0);
  assert.strictEqual(hoursShortfallDeductionDays(6 * 60 - 30, 6, S), 0); // على حد السماح
  assert.ok(hoursShortfallDeductionDays(3 * 60, 6, S) > 0.49);
  assert.strictEqual(hoursShortfallDeductionDays(0, 6, S), 1);
});

// ── الشهر الكامل ─────────────────────────────────────────────────────────────
console.log('\nخصومات الشهر');

const day = (ymd: string, o: Partial<Parameters<typeof computeMonthDeductions>[0]['days'][0]> = {}) =>
  ({ ymd, status: 'present_offline' as const, ...o });

ok('السقف اليومي بيمنع تجاوز يوم واحد من تأخير + انصراف + ساعات', () => {
  const r = computeMonthDeductions({
    days: [day('2026-09-01', { lateMinutes: 130, earlyLeaveMinutes: 130, onScreenMinutes: 0, targetHours: 6 })],
    settings: S,
  });
  // 1 + 1 + 1 = 3 قبل السقف → 1 بعده
  assert.strictEqual(r.days[0].totalDays, 1);
  assert.strictEqual(r.totals.totalDays, 1);
});

ok('الغياب بره السقف — يومين بيفضلوا يومين', () => {
  const r = computeMonthDeductions({ days: [day('2026-09-01', { status: 'absent' })], settings: S });
  assert.strictEqual(r.totals.totalDays, 2);
});

ok('تكرار الغياب بيتحسب بالترتيب الزمني مهما كان ترتيب الإدخال', () => {
  const three = ['2026-09-01', '2026-09-05', '2026-09-09'].map((d) => day(d, { status: 'absent' }));
  const forward = computeMonthDeductions({ days: three, settings: S });
  const reversed = computeMonthDeductions({ days: [...three].reverse(), settings: S });
  assert.strictEqual(forward.totals.totalDays, 8); // 2 + 2 + 4
  assert.strictEqual(reversed.totals.totalDays, 8);
});

ok('بنك التأخير: أول 6 تأخيرات خفيفة مجانية، والسابع بيتخصم', () => {
  // 10 دقايق فوق السماح × 6 أيام = 60 دقيقة = الرصيد كله.
  const days = Array.from({ length: 7 }, (_, i) =>
    day(`2026-09-${String(i + 1).padStart(2, '0')}`, { lateMinutes: 30 }));
  const r = computeMonthDeductions({ days, settings: S });
  assert.strictEqual(r.totals.lateBankUsedMinutes, 60);
  assert.strictEqual(r.totals.lateBankRemainingMinutes, 0);
  assert.strictEqual(r.totals.totalDays, 0.25); // اليوم السابع بس
});

ok('البنك كامل-أو-لا-شيء لليوم — مفيش خصم مرتين على نفس التأخير', () => {
  // الرصيد الباقي 5 دقايق واليوم محتاج 10 → اليوم بيتخصم بالسلّم والرصيد ما بيتلمسش.
  const s: AttendanceSettings = mergeAttendanceSettings({ ...S, lateBankMonthlyMinutes: 5 });
  const r = computeMonthDeductions({ days: [day('2026-09-01', { lateMinutes: 30 })], settings: s });
  assert.strictEqual(r.totals.lateBankUsedMinutes, 0);
  assert.strictEqual(r.totals.lateBankRemainingMinutes, 5, 'الرصيد ما اتصرفش');
  assert.strictEqual(r.totals.totalDays, 0.25);
});

ok('التأخير الكبير مبيمسّش الرصيد', () => {
  const r = computeMonthDeductions({ days: [day('2026-09-01', { lateMinutes: 90 })], settings: S });
  assert.strictEqual(r.totals.lateBankRemainingMinutes, 60);
  assert.strictEqual(r.totals.totalDays, 0.5);
});

ok('البنك بيتصرف بالترتيب الزمني مهما كان ترتيب الإدخال', () => {
  const days = Array.from({ length: 7 }, (_, i) =>
    day(`2026-09-${String(i + 1).padStart(2, '0')}`, { lateMinutes: 30 }));
  const forward = computeMonthDeductions({ days, settings: S });
  const reversed = computeMonthDeductions({ days: [...days].reverse(), settings: S });
  assert.strictEqual(forward.totals.totalDays, reversed.totals.totalDays);
  // ونفس اليوم بالظبط هو اللي اتخصم — مش بس نفس الإجمالي.
  const lateDay = (r: typeof forward) => r.days.find((d) => d.totalDays > 0)!.ymd;
  assert.strictEqual(lateDay(forward), lateDay(reversed));
});

ok('«معذور» بيصفّر اليوم وبيطلعه من عدّاد التكرار', () => {
  const r = computeMonthDeductions({
    days: [
      day('2026-09-01', { status: 'absent', excused: true }),
      day('2026-09-05', { status: 'absent' }),
    ],
    settings: S,
  });
  // اليوم المعذور مش بيتحسب، فاللي بعده لسه «أول غياب» = يومين مش 4
  assert.strictEqual(r.totals.totalDays, 2);
  assert.strictEqual(r.totals.excusedCount, 1);
});

ok('الإجازة والطوارئ مفيهمش خصم', () => {
  const r = computeMonthDeductions({
    days: [day('2026-09-01', { status: 'leave_planned' }), day('2026-09-02', { status: 'emergency' })],
    settings: S,
  });
  assert.strictEqual(r.totals.totalDays, 0);
});

ok('قفل النظام بيمنع الفلوس بس — الأيام والتأخير بيفضلوا محسوبين للمراقبة', () => {
  const off: AttendanceSettings = mergeAttendanceSettings({ ...S, systemEnabled: false });
  const r = computeMonthDeductions({ days: [day('2026-09-01', { lateMinutes: 45 })], settings: off });
  // ده بالظبط اللي الإعدادات بتوعد بيه: «سجّل ونبّه من غير خصم فلوس».
  assert.strictEqual(r.totals.lateMinutes, 45);
  assert.strictEqual(r.totals.totalDays, 0.25); // الأيام بتتحسب — تحويلها لفلوس بيتقفل فوق
});

// ── قيمة اليوم ───────────────────────────────────────────────────────────────
console.log('\nقيمة اليوم');

ok('سبتمبر 2026 (30 يوم، 4 جُمع) = 26 يوم مدفوع', () => {
  assert.strictEqual(payableDaysInMonth('2026-09', ['friday']), 26);
  assert.strictEqual(Math.round(dayValue(5200, '2026-09', ['friday'])), 200);
});

ok('الإجازة الأسبوعية المزدوجة بتقلّل المقام فتغلّي اليوم', () => {
  const one = dayValue(6000, '2026-09', ['friday']);
  const two = dayValue(6000, '2026-09', ['friday', 'saturday']);
  assert.ok(two > one);
});

// ── التحقق من الموقع ─────────────────────────────────────────────────────────
console.log('\nالتحقق من الموقع');

const withOffice: AttendanceSettings = mergeAttendanceSettings({
  ...S,
  locations: [{ id: 'a', label: 'المكتب', lat: 30.0444, lng: 31.2357, radiusMeters: 150 }],
});

ok('جوّه النطاق = مؤكد', () => {
  const v = verifyLocation({ lat: 30.0444, lng: 31.2357, accuracy: 20 }, withOffice);
  assert.strictEqual(v.verified, true);
});

ok('بره النطاق = غير مؤكد بسبب واضح', () => {
  const v = verifyLocation({ lat: 30.06, lng: 31.26, accuracy: 20 }, withOffice);
  assert.strictEqual(v.verified, false);
  assert.strictEqual(v.reason, 'out-of-range');
});

ok('الدقة الوحشة مش بترفض المكان — بتتسجّل كسبب منفصل', () => {
  const v = verifyLocation({ lat: 30.0444, lng: 31.2357, accuracy: 5000 }, withOffice);
  assert.strictEqual(v.verified, false);
  assert.strictEqual(v.reason, 'poor-accuracy');
});

ok('مفيش موقع (إذن مرفوض) ≠ بره النطاق', () => {
  assert.strictEqual(verifyLocation(null, withOffice).reason, 'no-fix');
});

// ── تقييد الأماكن لكل موظف (الشيفت المسائي من البيت) ────────────────────────
const twoHomes: AttendanceSettings = mergeAttendanceSettings({
  ...S,
  locations: [
    { id: 'home_a', label: 'بيت أ', lat: 30.0444, lng: 31.2357, radiusMeters: 150 },
    { id: 'home_b', label: 'بيت ب', lat: 31.2001, lng: 29.9187, radiusMeters: 150 }, // إسكندرية
  ],
});

ok('🔒 موظف مربوط ببيته ميعدّيش من بيت زميله', () => {
  const atHomeB = { lat: 31.2001, lng: 29.9187, accuracy: 20 };
  // من غير تقييد: بيعدّي، لأن الدالة بتقبل **أقرب** مكان من القايمة كلها.
  assert.strictEqual(verifyLocation(atHomeB, twoHomes).verified, true);
  // بالتقييد: مرفوض — وده الفرق بين نظام حضور ونظام شكلي.
  const v = verifyLocation(atHomeB, twoHomes, ['home_a']);
  assert.strictEqual(v.verified, false);
  assert.strictEqual(v.reason, 'out-of-range');
  assert.strictEqual(v.locationId, 'home_a', 'المسافة لازم تتقاس لمكانه هو');
});

ok('الموظف بيعدّي من مكانه هو', () => {
  const v = verifyLocation({ lat: 30.0444, lng: 31.2357, accuracy: 20 }, twoHomes, ['home_a']);
  assert.strictEqual(v.verified, true);
});

ok('قايمة فاضية = أي مكان مسجّل (السلوك القديم للمكتب المشترك)', () => {
  assert.strictEqual(verifyLocation({ lat: 31.2001, lng: 29.9187 }, twoHomes, []).verified, true);
  assert.strictEqual(verifyLocation({ lat: 31.2001, lng: 29.9187 }, twoHomes, null).verified, true);
});

ok('موظف مربوط بمكان اتمسح = إعداد ناقص مش مخالفة', () => {
  // «بره النطاق» كان هيبان كأن الموظف بيغش، والحقيقة إن المدير مسح المكان.
  const v = verifyLocation({ lat: 30.0444, lng: 31.2357 }, twoHomes, ['deleted_place']);
  assert.strictEqual(v.reason, 'no-locations-configured');
});

ok('مفيش مكتب متسجّل = إعداد ناقص مش مخالفة', () => {
  assert.strictEqual(verifyLocation({ lat: 30, lng: 31, accuracy: 5 }, S).reason, 'no-locations-configured');
});

console.log(`\n✅ ${passed} حالة عدّت.\n`);
