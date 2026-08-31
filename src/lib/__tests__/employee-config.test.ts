/**
 * حلّ إعدادات الموظف — هدف الساعات والأماكن المسموحة.
 *
 * Run: npx tsx src/lib/__tests__/employee-config.test.ts
 *
 * هدف الساعات بيدخل مباشرة في خصم «نقص الساعات»، فكل حالة هنا فلوس.
 */

import assert from 'node:assert';
import {
  resolveEmployeeConfig,
  dominantShift,
  SHIFT_TARGET_HOURS_FROM_MONTH,
  type EmployeeConfigInput,
} from '../attendance/employee-config';
import { DEFAULT_ATTENDANCE_SETTINGS } from '../attendance/settings-types';
import type { WeekSchedule } from '../shift-types';

const S = DEFAULT_ATTENDANCE_SETTINGS;
let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const morningWeek: WeekSchedule = {
  saturday: { morning: true }, sunday: { morning: true }, monday: { morning: true },
  tuesday: { morning: true }, wednesday: { morning: true }, thursday: { morning: true },
};
const eveningWeek: WeekSchedule = {
  saturday: { evening: true }, sunday: { evening: true }, monday: { evening: true },
  tuesday: { evening: true }, wednesday: { evening: true }, thursday: { evening: true },
};

const mod = (extra: Partial<EmployeeConfigInput> = {}): EmployeeConfigInput => ({
  uid: 'u1', role: 'moderator', ...extra,
});

console.log('\nالشيفت الغالب');

ok('جدول صباحي كامل = صباحي', () => {
  assert.strictEqual(dominantShift(morningWeek), 'morning');
});

ok('جدول مسائي كامل = مسائي', () => {
  assert.strictEqual(dominantShift(eveningWeek), 'evening');
});

ok('جدول مختلط بيرجّع الأكتر', () => {
  const mixed: WeekSchedule = {
    saturday: { morning: true }, sunday: { morning: true },
    monday: { evening: true },
  };
  assert.strictEqual(dominantShift(mixed), 'morning');
});

ok('التعادل بيروح للصباحي (الأطول)', () => {
  // الغلط في اتجاه «مطالب بساعة زيادة» بيتصلّح بشكوى؛ الاتجاه التاني بيعدّي بالسكوت.
  const tied: WeekSchedule = { saturday: { morning: true }, sunday: { evening: true } };
  assert.strictEqual(dominantShift(tied), 'morning');
});

ok('مفيش جدول = null مش صباحي', () => {
  assert.strictEqual(dominantShift(null), null);
  assert.strictEqual(dominantShift({}), null);
  assert.strictEqual(dominantShift({ saturday: {} }), null);
});

console.log('\nهدف الساعات');

ok('صباحي 8 ساعات · مسائي 7', () => {
  const m = resolveEmployeeConfig(mod({ shiftSchedule: morningWeek }), S, '2026-09');
  const e = resolveEmployeeConfig(mod({ shiftSchedule: eveningWeek }), S, '2026-09');
  assert.strictEqual(m.onScreenTargetHours, 8);
  assert.strictEqual(e.onScreenTargetHours, 7);
});

ok('الرقم الصريح من المدير بيغلب الشيفت', () => {
  const cfg = resolveEmployeeConfig(
    mod({ shiftSchedule: morningWeek, attendanceProfile: { onScreenTargetHours: 5 } }),
    S, '2026-09',
  );
  assert.strictEqual(cfg.onScreenTargetHours, 5);
});

ok('صفر صريح بيقفل الخاصية — مش بيرجع للاشتقاق', () => {
  // ده الطريقة الوحيدة لقفل الخاصية عن موظف معيّن؛ لو الاشتقاق غلب الصفر
  // مكانش فيه أي طريقة يستثني بيها المدير حد.
  const cfg = resolveEmployeeConfig(
    mod({ shiftSchedule: morningWeek, attendanceProfile: { onScreenTargetHours: 0 } }),
    S, '2026-09',
  );
  assert.strictEqual(cfg.onScreenTargetHours, 0);
});

ok('⚠️ الشهور قبل سبتمبر 2026 هدفها صفر — مفيش خصم بأثر رجعي', () => {
  // قبل التغيير ده الافتراضي كان صفر (الخاصية مقفولة). لو الاشتقاق سرى على
  // الشهور القديمة، فتح شهر قديم في المحاسبة كان هيولّد خصم اتخلق من تغيير
  // كود مش من سلوك الموظف.
  const aug = resolveEmployeeConfig(mod({ shiftSchedule: morningWeek }), S, '2026-08');
  assert.strictEqual(aug.onScreenTargetHours, 0);
  assert.strictEqual(SHIFT_TARGET_HOURS_FROM_MONTH, '2026-09');
});

ok('🔴 الرقم الصريح كمان مقفول على سبتمبر — مفيش تسرّب رجعي', () => {
  // النسخة الأولى كانت بتفحص الرقم الصريح **قبل** حارس الشهر، فمدير يحط
  // 8 ساعات النهاردة كان بيولّد خصم «نقص ساعات» على يونيو — مرتب اتدفع خلاص.
  const cfg = resolveEmployeeConfig(
    mod({ shiftSchedule: morningWeek, attendanceProfile: { onScreenTargetHours: 8 } }),
    S, '2026-06',
  );
  assert.strictEqual(cfg.onScreenTargetHours, 0);
});

ok('صفر متخزّن كنص لسه بيقفل الخاصية', () => {
  // `typeof === "number"` كان بيفشل على "0" فيقع على الاشتقاق — يعني الصفر
  // الصريح (الطريقة الوحيدة لاستثناء موظف) كان بيتحوّل لـ8 ساعات وخصم.
  const cfg = resolveEmployeeConfig(
    mod({ shiftSchedule: morningWeek, attendanceProfile: { onScreenTargetHours: '0' as never } }),
    S, '2026-09',
  );
  assert.strictEqual(cfg.onScreenTargetHours, 0);
});

ok('موظف بلا جدول شيفتات = صفر مش 8', () => {
  const cfg = resolveEmployeeConfig(mod({}), S, '2026-09');
  assert.strictEqual(cfg.onScreenTargetHours, 0);
});

console.log('\nالأماكن المسموحة');

ok('غير محددة = فاضية (أي مكان مسجّل)', () => {
  assert.deepStrictEqual(resolveEmployeeConfig(mod({}), S).allowedLocationIds, []);
});

ok('بتتقرا من بروفايل الموظف', () => {
  const cfg = resolveEmployeeConfig(
    mod({ attendanceProfile: { allowedLocationIds: ['home_sara'] } }), S,
  );
  assert.deepStrictEqual(cfg.allowedLocationIds, ['home_sara']);
});

console.log(`\n✅ ${passed} حالة عدّت.`);
