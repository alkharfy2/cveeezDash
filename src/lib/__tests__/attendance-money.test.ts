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
import { computeTieredCommission } from '../payroll';
import {
  DEFAULT_ATTENDANCE_SETTINGS,
  lateDeductionDays,
  absentDeductionDays,
  hoursShortfallDeductionDays,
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

// ── عمولة الشرائح ────────────────────────────────────────────────────────────
console.log('\nعمولة الشرائح (تصاعدية — كل مهمة بنسبة شريحتها)');

ok('أول 21 مهمة عمولتها صفر', () => {
  const r = computeTieredCommission(Array(21).fill(400), S.commissionTiers);
  assert.strictEqual(r.commission, 0);
  assert.strictEqual(r.freeTasks, 21);
});

ok('120 مهمة × 400 صافي = 1,828 ج (مش 2,376 ولا 2,880)', () => {
  const r = computeTieredCommission(Array(120).fill(400), S.commissionTiers);
  // 22–50: 29×400×3% = 348 | 51–100: 50×400×5% = 1000 | 101–120: 20×400×6% = 480
  assert.strictEqual(Math.round(r.commission), 1828);
  assert.strictEqual(r.topPercent, 6);
  // النسبة الواحدة على المهام من 22 كانت هتدي 2376 — التأكيد ده هو اللي بيمنع
  // إن حد يحوّلها لنسبة مسطحة بالغلط.
  assert.notStrictEqual(Math.round(r.commission), 2376);
});

ok('المهمة رقم 22 بالظبط هي أول مهمة فيها عمولة', () => {
  const at21 = computeTieredCommission(Array(21).fill(1000), S.commissionTiers).commission;
  const at22 = computeTieredCommission(Array(22).fill(1000), S.commissionTiers).commission;
  assert.strictEqual(at21, 0);
  assert.strictEqual(Math.round(at22), 30); // 1000 × 3%
});

ok('الشريحة المفتوحة (151+) بتشتغل على كل الزيادة', () => {
  const r = computeTieredCommission(Array(200).fill(100), S.commissionTiers);
  const top = r.breakdown.find((b) => b.percent === 7);
  assert.ok(top, 'الشريحة 7% لازم تظهر');
  assert.strictEqual(top!.tasks, 50); // 151..200
});

ok('صافي الربح السالب بيتحسب صفر مش بيقلّل العمولة', () => {
  const r = computeTieredCommission([...Array(21).fill(0), -5000, 1000], S.commissionTiers);
  assert.strictEqual(Math.round(r.commission), 30); // المهمة السالبة = 0، والتانية 1000×3%
});

ok('مجموع تفصيل الشرائح = إجمالي العمولة', () => {
  const r = computeTieredCommission(Array(175).fill(333), S.commissionTiers);
  const sum = r.breakdown.reduce((s, b) => s + b.amount, 0);
  assert.ok(Math.abs(sum - r.commission) < 0.001);
});

// ── سلّم التأخير ─────────────────────────────────────────────────────────────
console.log('\nسلّم التأخير');

ok('1–9 دقيقة سماح، 10 دقايق ربع يوم', () => {
  assert.strictEqual(lateDeductionDays(0, S), 0);
  assert.strictEqual(lateDeductionDays(9, S), 0);
  assert.strictEqual(lateDeductionDays(10, S), 0.25);
});

ok('حدود الشرائح بالظبط: 59 ربع / 60 نص / 119 نص / 120 يوم', () => {
  assert.strictEqual(lateDeductionDays(59, S), 0.25);
  assert.strictEqual(lateDeductionDays(60, S), 0.5);
  assert.strictEqual(lateDeductionDays(119, S), 0.5);
  assert.strictEqual(lateDeductionDays(120, S), 1);
  assert.strictEqual(lateDeductionDays(600, S), 1);
});

ok('الغياب: يومين أول مرة، 4 أيام كل مرة بعدها', () => {
  assert.strictEqual(absentDeductionDays(0, S), 2);
  assert.strictEqual(absentDeductionDays(1, S), 4);
  assert.strictEqual(absentDeductionDays(7, S), 4);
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
  const forward = computeMonthDeductions({
    days: [day('2026-09-01', { status: 'absent' }), day('2026-09-05', { status: 'absent' })],
    settings: S,
  });
  const reversed = computeMonthDeductions({
    days: [day('2026-09-05', { status: 'absent' }), day('2026-09-01', { status: 'absent' })],
    settings: S,
  });
  assert.strictEqual(forward.totals.totalDays, 6); // 2 + 4
  assert.strictEqual(reversed.totals.totalDays, 6);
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

ok('مفيش مكتب متسجّل = إعداد ناقص مش مخالفة', () => {
  assert.strictEqual(verifyLocation({ lat: 30, lng: 31, accuracy: 5 }, S).reason, 'no-locations-configured');
});

console.log(`\n✅ ${passed} حالة عدّت.\n`);
