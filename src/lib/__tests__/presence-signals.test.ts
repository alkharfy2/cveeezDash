/**
 * منطق قرار الخمول وعيّنة اللوكيشن.
 *
 * Run: npx tsx src/lib/__tests__/presence-signals.test.ts
 *
 * الدوال دي بتتحكم في رقم بنخصم عليه فلوس (`onScreenMinutes`)، فأي تغيير في
 * العتبات لازم يعدّي من هنا. الجزء اللي بيلمس المتصفح (trackActivity /
 * sampleLocationSilently) مش متختبر هنا — هو غلاف رفيع على DOM APIs.
 */

import assert from 'node:assert';
import {
  isIdle,
  shouldSampleLocation,
  IDLE_AFTER_MS,
  LOCATION_SAMPLE_EVERY_MS,
} from '../attendance/presence-signals';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const T0 = 1_700_000_000_000;

console.log('\nكشف الخمول');

ok('العتبة ربع ساعة بالظبط (قرار المالك)', () => {
  assert.strictEqual(IDLE_AFTER_MS, 15 * 60_000);
});

ok('نشاط لسه جديد = مش خامل', () => {
  assert.strictEqual(isIdle(T0, T0), false);
  assert.strictEqual(isIdle(T0, T0 + 14 * 60_000), false);
});

ok('على العتبة بالظبط = خامل', () => {
  // `>=` مش `>` — دقيقة 15 لازم تعدّ، وإلا العتبة فعلياً بقت 15 دقيقة وجزء.
  assert.strictEqual(isIdle(T0, T0 + IDLE_AFTER_MS), true);
});

ok('ساعة من غير حركة = خامل', () => {
  assert.strictEqual(isIdle(T0, T0 + 60 * 60_000), true);
});

console.log('\nعيّنة اللوكيشن');

ok('العتبة ساعة (قرار المالك: كل ساعة على الأقل)', () => {
  assert.strictEqual(LOCATION_SAMPLE_EVERY_MS, 60 * 60_000);
});

ok('عمرها ما اتاخدت (0) = خد عيّنة فوراً', () => {
  // لو رجّعت false هنا، أول عيّنة كانت هتستنى ساعة بعد فتح الداشبورد.
  assert.strictEqual(shouldSampleLocation(0, T0), true);
});

ok('عيّنة من نص ساعة = استنى', () => {
  assert.strictEqual(shouldSampleLocation(T0, T0 + 30 * 60_000), false);
});

ok('عيّنة من ساعة = خد عيّنة جديدة', () => {
  assert.strictEqual(shouldSampleLocation(T0, T0 + LOCATION_SAMPLE_EVERY_MS), true);
});

console.log(`\n✅ ${passed} حالة عدّت.`);
