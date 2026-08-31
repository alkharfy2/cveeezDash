/**
 * توجيه الخدمات — مين ينفّذ إيه، وإمتى التاسك محتاج مصمم.
 *
 * Run: npx tsx src/lib/__tests__/service-routing.test.ts
 *
 * كل حالة هنا هي قرار المالك (أغسطس 2026) مكتوب كتأكيد. التوجيه ده بيتحكم في
 * إن الفورم يقبل يحفظ من غير مصمم — فأي «تبسيط» بيغيّره بالغلط بيرجّع النظام
 * لحالة إن كل تاسك سيرة ذاتية يتنسب لمصمم عمره ما لمسه.
 */

import assert from 'node:assert';
import {
  serviceOwner,
  taskNeedsDesigner,
  internalSlaHours,
  taskInternalSlaHours,
} from '../service-routing';
import type { ServiceType } from '../types/task';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const svc = (type: ServiceType) => ({ type });

console.log('\nمين ينفّذ الخدمة');

ok('كل أنواع السيرة الذاتية على المودريتور', () => {
  const cvTypes: ServiceType[] = [
    'سيرة ذاتية (ATS)',
    'سيرة ذاتية (Standard)',
    'سيرة ذاتية بنمط Europass',
    'سيرة ذاتية بنمط الخليج',
    'تعديل/تحسين السيرة',
  ];
  for (const t of cvTypes) assert.strictEqual(serviceOwner(t), 'moderator', t);
});

ok('البورتفوليو على المودريتور واللاندنج على مصمم خارجي', () => {
  // الاتنين كانوا نوع واحد («بورتفوليو أعمال») قبل أغسطس 2026، واللي كان بيخلّي
  // التوجيه مستحيل — التأكيد ده هو اللي بيمنع دمجهم تاني.
  assert.strictEqual(serviceOwner('بورتفوليو أعمال'), 'moderator');
  assert.strictEqual(serviceOwner('لاندنج بيدج'), 'designer');
});

ok('لينكدإن والمواقع على مصمم خارجي', () => {
  assert.strictEqual(serviceOwner('تحسين بروفايل لينكدإن'), 'designer');
  assert.strictEqual(serviceOwner('تنسيق وتجهيز 10 مواقع توظيف'), 'designer');
});

ok('«وظيفتك علينا» باقة مركّبة — مش مصمم ومش مودريتور لوحده', () => {
  // لو صنّفناها 'designer' عشان الفورم يطلب مصمم، أي تقرير بيقيس شغل المودريتور
  // كان هيعدّيها كأنها شغل مصمم بالكامل — وهي أغلى باقة في التسعيرة.
  assert.strictEqual(serviceOwner('وظيفتك علينا'), 'both');
});

console.log('\nالتاسك محتاج مصمم؟');

ok('تاسك سيرة ذاتية بس = مفيش مصمم', () => {
  assert.strictEqual(taskNeedsDesigner([svc('سيرة ذاتية (ATS)')]), false);
  assert.strictEqual(taskNeedsDesigner([svc('سيرة ذاتية (ATS)'), svc('بورتفوليو أعمال')]), false);
});

ok('خدمة واحدة على مصمم في وسط تاسك كبير = التاسك محتاج مصمم', () => {
  assert.strictEqual(
    taskNeedsDesigner([svc('سيرة ذاتية (ATS)'), svc('تحسين بروفايل لينكدإن')]),
    true,
  );
});

ok('الباقة المركّبة محتاجة مصمم', () => {
  assert.strictEqual(taskNeedsDesigner([svc('وظيفتك علينا')]), true);
});

ok('⚠️ لستة خدمات فاضية بترجّع «مش محتاج مصمم»', () => {
  // ده صحيح منطقيًا (مفيش خدمة تحتاج مصمم) بس **خطر** في الفورم: الفحص ده لازم
  // ييجي بعد التأكد إن فيه خدمات أصلاً، وإلا تاسك فاضي بيعدّي من غير مصمم ومن
  // غير خدمات. الترتيب ده متطبّق في create-task ومكتوب جنبه.
  assert.strictEqual(taskNeedsDesigner([]), false);
});

console.log('\nالهدف الداخلي (ساعتين للسيرة الذاتية)');

ok('السيرة الذاتية هدفها ساعتين', () => {
  assert.strictEqual(internalSlaHours('سيرة ذاتية (ATS)'), 2);
  assert.strictEqual(internalSlaHours('تعديل/تحسين السيرة'), 2);
});

ok('البورتفوليو شغل مودريتور بس من غير هدف ساعتين', () => {
  // تنبيه بيرن على كل تاسك من اليوم الأول محدش بيسمعه.
  assert.strictEqual(internalSlaHours('بورتفوليو أعمال'), null);
});

ok('شغل المصمم الخارجي مالوش هدف داخلي', () => {
  assert.strictEqual(internalSlaHours('تحسين بروفايل لينكدإن'), null);
  assert.strictEqual(internalSlaHours('لاندنج بيدج'), null);
  assert.strictEqual(internalSlaHours('وظيفتك علينا'), null);
});

ok('هدف التاسك = أقصر هدف بين خدماته', () => {
  assert.strictEqual(
    taskInternalSlaHours([svc('تحسين بروفايل لينكدإن'), svc('سيرة ذاتية (ATS)')]),
    2,
  );
});

ok('تاسك مالوش أي هدف داخلي بيرجّع null مش صفر', () => {
  // صفر كان معناه «مستحق دلوقتي» — يعني كل تاسك لينكدإن يتولد متأخر.
  assert.strictEqual(taskInternalSlaHours([svc('تحسين بروفايل لينكدإن')]), null);
  assert.strictEqual(taskInternalSlaHours([]), null);
});

console.log(`\n✅ ${passed} حالة عدّت.`);
