/**
 * كشف الأسعار في الرسايل الصادرة.
 *
 * Run: npx tsx src/lib/__tests__/quote-detect.test.ts
 *
 * الدالة دي بتحرّك العميل لعمود «يفكر»، وبتغذّي المطابقة التلقائية للإيصالات
 * في `night-sale`. إيجابية كاذبة = عميل بيتنقل لعمود غلط؛ سلبية كاذبة = سعر
 * ضايع والمطابقة التلقائية مابتشتغلش له.
 */

import assert from 'node:assert';
import { extractQuotedAmounts, containsQuote, toAsciiDigits } from '../whatsapp/quote-detect';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('\nتطبيع الأرقام');

ok('عربية-هندية وفارسية بتترجم لـASCII', () => {
  assert.strictEqual(toAsciiDigits('٢٥٠'), '250');
  assert.strictEqual(toAsciiDigits('۳۵۰'), '350');
  assert.strictEqual(toAsciiDigits('السعر ٧٥٠ جنيه'), 'السعر 750 جنيه');
});

console.log('\nأسعار حقيقية بتتمسك');

ok('الصيغ المصرية الشائعة', () => {
  assert.deepStrictEqual(extractQuotedAmounts('السعر 350 جنيه'), [350]);
  assert.deepStrictEqual(extractQuotedAmounts('350 جنية'), [350], 'جنية بـة — زي ما الناس بتكتب');
  assert.deepStrictEqual(extractQuotedAmounts('الباقة 750ج'), [750]);
  assert.deepStrictEqual(extractQuotedAmounts('التكلفة 980 ج.م'), [980]);
  assert.deepStrictEqual(extractQuotedAmounts('250 EGP'), [250]);
});

ok('أرقام عربية-هندية بسعر', () => {
  assert.deepStrictEqual(extractQuotedAmounts('السعر ٢٥٠ج'), [250]);
});

ok('كذا باقة في رد واحد = كذا رقم', () => {
  // `night-sale` بيطابق الإيصال على أي واحد فيهم، فلازم يترجعوا كلهم.
  const r = extractQuotedAmounts('البريميوم 1490 جنيه · المتكاملة 890 جنيه · الانطلاق 560 جنيه');
  assert.deepStrictEqual(r, [1490, 890, 560]);
});

ok('التكرار بيتشال', () => {
  assert.deepStrictEqual(extractQuotedAmounts('350 جنيه ... يعني 350 جنيه بس'), [350]);
});

console.log('\n⚠️ إيجابيات كاذبة لازم تترفض');

ok('وقت التسليم مش سعر', () => {
  // «24 ساعة» رقم في المدى، بس مفيش عملة جنبه.
  assert.deepStrictEqual(extractQuotedAmounts('التسليم خلال 24 ساعة'), []);
  assert.deepStrictEqual(extractQuotedAmounts('هيخلص في 48 ساعة'), []);
});

ok('رقم التليفون مش سعر', () => {
  assert.deepStrictEqual(extractQuotedAmounts('رقمنا 01012345678'), []);
});

ok('«ج» ورا حرف عربي مش عملة', () => {
  // من غير الحارس ده، «350 جميل» كانت هتتقرا 350 جنيه.
  assert.deepStrictEqual(extractQuotedAmounts('عندك 350 جميل جدا'), []);
  assert.deepStrictEqual(extractQuotedAmounts('في 500 جنيه'), [500], 'لكن جنيه لازم تعدّي');
});

ok('السنة لوحدها مش سعر', () => {
  assert.deepStrictEqual(extractQuotedAmounts('محدّثة لسنة 2026'), []);
});

ok('النسبة مش سعر', () => {
  assert.deepStrictEqual(extractQuotedAmounts('خصم 20% على الباقة'), []);
});

ok('برّه المدى بيترفض', () => {
  assert.deepStrictEqual(extractQuotedAmounts('99 جنيه'), [], 'أقل من أرخص خدمة');
  assert.deepStrictEqual(extractQuotedAmounts('99999 جنيه'), [], 'أكبر من أي باقة');
});

ok('نص فاضي مش بيكسر', () => {
  assert.deepStrictEqual(extractQuotedAmounts(''), []);
  assert.deepStrictEqual(extractQuotedAmounts('ازيك عامل ايه'), []);
});

console.log('\ncontainsQuote');

ok('بتتفق مع extractQuotedAmounts', () => {
  assert.strictEqual(containsQuote('السعر 350 جنيه'), true);
  assert.strictEqual(containsQuote('التسليم خلال 24 ساعة'), false);
});

console.log(`\n✅ ${passed} حالة عدّت.`);
