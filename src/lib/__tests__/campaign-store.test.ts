/**
 * حراسات حملات البوابة: الإيقاع، آلة الحالات، ومفاتيح الجمهور.
 *
 * Run: npx tsx src/lib/__tests__/campaign-store.test.ts
 *
 * الاختبارات دي بتغطّي الحاجات اللي **بتفشل بصمت**: نافذة ساعات مقلوبة بتوقف
 * الحملة للأبد من غير رسالة خطأ، وفجوة قصوى أقل من الدنيا بتطلّع أرقام سالبة،
 * ومفتاح جمهور غلط بيبعت لنفس العميل مرتين.
 */

import assert from 'node:assert';
import { clampPacing, canTransition, DEFAULT_PACING, PACING_LIMITS } from '../gateway/campaign-store';
import { audienceKey, extractPhoneFromDisplayName } from '../gateway/campaign-audience';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('\n── ضبط الإيقاع ──');

ok('القيم الافتراضية بتعدّي زي ما هي', () => {
  const p = clampPacing(undefined);
  assert.strictEqual(p.minGapSec, DEFAULT_PACING.minGapSec);
  assert.strictEqual(p.perNumberDailyCap, DEFAULT_PACING.perNumberDailyCap);
});

ok('فجوة قصيرة أوي بتترفع للحد الأدنى', () => {
  const p = clampPacing({ minGapSec: 5, maxGapSec: 10 });
  assert.strictEqual(p.minGapSec, PACING_LIMITS.minGapSec.min);
  assert.ok(p.maxGapSec >= p.minGapSec, `max ${p.maxGapSec} < min ${p.minGapSec}`);
});

ok('القصوى أقل من الدنيا → بتتساوى بيها (مفيش مدى سالب)', () => {
  const p = clampPacing({ minGapSec: 1200, maxGapSec: 600 });
  assert.ok(p.maxGapSec >= p.minGapSec, `max ${p.maxGapSec} < min ${p.minGapSec}`);
  // ده اللي المحرّك بيحسب بيه الفجوة — لازم يفضل موجب
  const span = Math.max(1, p.maxGapSec - p.minGapSec + 1);
  assert.ok(span >= 1);
});

ok('سقف يومي مبالغ فيه بيتقص', () => {
  assert.strictEqual(clampPacing({ perNumberDailyCap: 99999 }).perNumberDailyCap, PACING_LIMITS.perNumberDailyCap.max);
  assert.strictEqual(clampPacing({ perNumberDailyCap: 0 }).perNumberDailyCap, PACING_LIMITS.perNumberDailyCap.min);
});

ok('نافذة ساعات مقلوبة بترجع للافتراضي (مش بتقفل الحملة للأبد)', () => {
  const p = clampPacing({ allowedHours: { start: 21, end: 10 } });
  assert.ok(p.allowedHours.end > p.allowedHours.start, JSON.stringify(p.allowedHours));
  assert.deepStrictEqual(p.allowedHours, DEFAULT_PACING.allowedHours);
});

ok('نافذة ساعات متساوية برضه بترجع للافتراضي', () => {
  const p = clampPacing({ allowedHours: { start: 12, end: 12 } });
  assert.deepStrictEqual(p.allowedHours, DEFAULT_PACING.allowedHours);
});

ok('نافذة سليمة بتتحفظ', () => {
  const p = clampPacing({ allowedHours: { start: 9, end: 22 } });
  assert.deepStrictEqual(p.allowedHours, { start: 9, end: 22 });
});

ok('أيام الأسبوع بتتفلتر من القيم الغلط', () => {
  const p = clampPacing({ allowedWeekdays: [0, 3, 9, -1, 6] as number[] });
  assert.deepStrictEqual(p.allowedWeekdays, [0, 3, 6]);
});

ok('قيم مش أرقام بترجع للافتراضي مش NaN', () => {
  const p = clampPacing({ minGapSec: NaN, perNumberDailyCap: NaN });
  assert.ok(Number.isFinite(p.minGapSec));
  assert.ok(Number.isFinite(p.perNumberDailyCap));
});

console.log('\n── آلة حالات الحملة ──');

ok('المسار الطبيعي مسموح', () => {
  assert.ok(canTransition('draft', 'ready'));
  assert.ok(canTransition('ready', 'running'));
  assert.ok(canTransition('running', 'paused'));
  assert.ok(canTransition('paused', 'running'));
  assert.ok(canTransition('halted', 'running'));
});

ok('مايصحش تشغّل مسودة من غير ما تبنيها', () => {
  assert.ok(!canTransition('draft', 'running'));
});

ok('الحملة الخالصة أو الملغية مش بترجع تشتغل', () => {
  assert.ok(!canTransition('completed', 'running'));
  assert.ok(!canTransition('cancelled', 'running'));
  assert.ok(!canTransition('cancelled', 'ready'));
});

console.log('\n── استخراج الرقم من الاسم (بيانات حقيقية من WAHA) ──');

ok('رقم مغلّف بعلامات اتجاه Unicode', () => {
  // ده الشكل الحقيقي: U+2066 LRI + "+20 10 ..." — 567 من 629 محادثة على رقم 38
  assert.strictEqual(extractPhoneFromDisplayName('⁦+20 100 123 4567⁩'), '201001234567');
});

ok('صيغ أرقام متنوعة', () => {
  assert.strictEqual(extractPhoneFromDisplayName('+201001234567'), '201001234567');
  assert.strictEqual(extractPhoneFromDisplayName('201001234567'), '201001234567');
  assert.strictEqual(extractPhoneFromDisplayName('+20 (100) 123-4567'), '201001234567');
});

ok('الاسم الحقيقي مش بيتقرا كرقم', () => {
  assert.strictEqual(extractPhoneFromDisplayName('أحمد محمد'), null);
  assert.strictEqual(extractPhoneFromDisplayName('Ahmed 2'), null);   // فيه حروف
  assert.strictEqual(extractPhoneFromDisplayName('@mohamed'), null);
  assert.strictEqual(extractPhoneFromDisplayName(''), null);
  assert.strictEqual(extractPhoneFromDisplayName(null), null);
});

ok('أرقام قصيرة/طويلة أوي مش أرقام تليفون', () => {
  assert.strictEqual(extractPhoneFromDisplayName('123'), null);
  assert.strictEqual(extractPhoneFromDisplayName('1234567890123456789'), null);
});

console.log('\n── مفاتيح الجمهور (منع الإرسال المزدوج) ──');

ok('lid ورقم في فضاءين مختلفين تمامًا', () => {
  const lid = audienceKey('201001234567@lid');
  const phone = audienceKey('201001234567@c.us');
  assert.ok(lid?.startsWith('lid:'), String(lid));
  assert.ok(phone?.startsWith('ph:'), String(phone));
  assert.notStrictEqual(lid, phone); // ⚠️ لو اتساووا، lid هيتعامل كرقم تليفون
});

ok('نفس الرقم بصيغ مختلفة = نفس المفتاح', () => {
  const a = audienceKey('+201001234567');
  const b = audienceKey('201001234567@c.us');
  const c = audienceKey('201001234567');
  assert.strictEqual(a, b);
  assert.strictEqual(b, c);
});

ok('عناوين مش صالحة بترجع null', () => {
  assert.strictEqual(audienceKey('123'), null);
  assert.strictEqual(audienceKey('20100@g.us'), null);   // جروب
  assert.strictEqual(audienceKey(''), null);
});

console.log(`\n✅ ${passed} اختبار عدّى\n`);
