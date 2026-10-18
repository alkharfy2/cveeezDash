import assert from 'node:assert/strict';
import { collectAllowedNumbers, validateBrandReply } from '../brands/brand-ai-guard';

const allowed = { allowedPrices: [450, 1200, 12.5], allowedPhones: ['01012345678'] };
for (const text of ['٤٥٠ ج', '1,200 جنيه', '١٬٢٠٠ جنيه', '1.200 جنيه', 'بـ450', 'ب 450', 'ب 3 قطع', 'بـ3 أيام', 'عندنا 3 مقاسات', 'السعر 12.5 EGP', 'كلمنا ٠١٠ ١٢٣٤-٥٦٧٨', 'نفس الأسلوب 10 دقايق', 'رقم الطلب 77']) {
  assert.equal(validateBrandReply(text, allowed).ok, true, text);
}
for (const text of ['٤٥١ ج', '1201ج', 'بـ451', 'ب 451', 'السعر 1.201 جنيه', 'بـ2.5']) {
  assert.equal(validateBrandReply(text, allowed).reason, 'price_not_allowed', text);
}
assert.equal(validateBrandReply('كلمنا 01112345678', allowed).reason, 'phone_not_allowed');
assert.equal(validateBrandReply('كلمنا ٠١١ ١٢٣٤-٥٦٧٨', allowed).reason, 'phone_not_allowed');
assert.equal(validateBrandReply('الرد المقترح: أهلاً', allowed).reason, 'quality_block');
assert.equal(validateBrandReply('مضمون ١٠٠٪', allowed).reason, 'forbidden_claim');
assert.equal(validateBrandReply('Guaranteed!', allowed).reason, 'forbidden_claim');
assert.equal(validateBrandReply('أ'.repeat(1201), allowed).reason, 'reply_too_long');
assert.equal(validateBrandReply('  ', allowed).reason, 'empty_reply');
const numbers = collectAllowedNumbers(['٤٥٠ و1,200 و1٬200 و1.200 و12.5', 'تليفون ٠١٠ ١٢٣٤-٥٦٧٨']);
for (const n of [450, 1200, 12.5]) assert.ok(numbers.prices.includes(n));
assert.deepEqual(numbers.phones, ['01012345678']);
console.log('✓ brand reply exact prices, quantity exceptions, phones, quality and length');
