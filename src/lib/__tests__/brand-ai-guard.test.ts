import assert from 'node:assert/strict';
import { collectAllowedNumbers, validateBrandReply } from '../brands/brand-ai-guard';

const allowed = { allowedPrices: [450, 1200, 12.5], allowedPhones: ['01012345678'] };
for (const text of ['٤٥٠ ج', '1,200 جنيه', '١٬٢٠٠ جنيه', '1.200 جنيه', 'بـ450', 'ب 450', 'ب 3 قطع', 'بـ3 أيام', 'عندنا 3 مقاسات', 'السعر 12.5 EGP', 'EGP 450', 'السعر 450', 'سعرها هو 1200', 'كلمنا ٠١٠ ١٢٣٤-٥٦٧٨', 'كلمنا +20 101 234 5678', 'نفس الأسلوب 10 دقايق', 'رقم الطلب 77']) {
  assert.equal(validateBrandReply(text, allowed).ok, true, text);
}
for (const text of ['٤٥١ ج', '1201ج', 'بـ451', 'ب 451', 'السعر 1.201 جنيه', 'بـ2.5', 'السعر 999', 'EGP 999', 'سعرها بـ 999', 'ج.م 999']) {
  assert.equal(validateBrandReply(text, allowed).reason, 'price_not_allowed', text);
}
assert.equal(validateBrandReply('كلمنا 01112345678', allowed).reason, 'phone_not_allowed');
assert.equal(validateBrandReply('كلمنا ٠١١ ١٢٣٤-٥٦٧٨', allowed).reason, 'phone_not_allowed');
assert.equal(validateBrandReply('اتصل +201112345678', allowed).reason, 'phone_not_allowed', 'international form is checked too');
assert.equal(validateBrandReply('اتصل 00201112345678', allowed).reason, 'phone_not_allowed');
assert.equal(validateBrandReply('الرد المقترح: أهلاً', allowed).reason, 'quality_block');
assert.equal(validateBrandReply('مضمون ١٠٠٪', allowed).reason, 'forbidden_claim');
assert.equal(validateBrandReply('Guaranteed!', allowed).reason, 'forbidden_claim');
assert.equal(validateBrandReply('أ'.repeat(1201), allowed).reason, 'reply_too_long');
assert.equal(validateBrandReply('  ', allowed).reason, 'empty_reply');

// Only numbers written as amounts become allowed prices; phone digits never do.
const numbers = collectAllowedNumbers(['الشحن ٤٥٠ ج و1,200 جنيه و1٬200 ج و1.200 جنيه و12.5 EGP', 'التوصيل خلال 3 أيام', 'فودافون كاش ٠١٠ ١٢٣٤-٥٦٧٨ أو +20 114 516 6166']);
for (const n of [450, 1200, 12.5]) assert.ok(numbers.prices.includes(n), String(n));
assert.equal(numbers.prices.includes(3), false, '«3 أيام» is not a price');
assert.equal(numbers.prices.some(n => n > 100000), false, 'phone digits are not prices');
assert.deepEqual(numbers.phones.sort(), ['01012345678', '01145166166']);
assert.equal(validateBrandReply('السعر 3 جنيه', { allowedPrices: numbers.prices, allowedPhones: numbers.phones }).reason, 'price_not_allowed');
assert.equal(validateBrandReply('حوّل على 01145166166', { allowedPrices: numbers.prices, allowedPhones: numbers.phones }).ok, true);
for (const text of ['wa.me/201112345678', '011.1234.5678', '011/1234/5678', '0233334444']) {
  assert.equal(validateBrandReply(text, allowed).reason, 'phone_not_allowed', text);
  const memory = collectAllowedNumbers(['اتصل ' + text]);
  assert.equal(validateBrandReply(text, { allowedPrices: memory.prices, allowedPhones: memory.phones }).ok, true, text);
}
for (const text of ['0233334444', '+20 2 3333 4444', '0020233334444']) {
  assert.deepEqual(collectAllowedNumbers([text]).phones, ['0233334444'], text);
  assert.equal(validateBrandReply(text, { allowedPrices: [], allowedPhones: ['0233334444'] }).ok, true, text);
}
for (const text of ['من 100-150 جنيه', '100 لـ 150 جنيه', '100 إلى 150 ج']) assert.equal(validateBrandReply(text, { allowedPrices: [150], allowedPhones: [] }).reason, 'price_not_allowed', text);
assert.equal(validateBrandReply('بين 250 و 300 جنيه', { allowedPrices: [250, 300], allowedPhones: [] }).ok, true);
assert.equal(validateBrandReply('3 آلاف جنيه', { allowedPrices: [3000], allowedPhones: [] }).ok, true);
assert.equal(validateBrandReply('3 آلاف جنيه', { allowedPrices: [3], allowedPhones: [] }).reason, 'price_not_allowed');
for (const text of ['1.5 ألف جنيه', 'ألف جنيه', 'الفين جنيه']) assert.equal(validateBrandReply(text, { allowedPrices: [1000, 1500, 2000], allowedPhones: [] }).ok, true, text);
for (const text of ['السعر تسعمية جنيه', 'بخمسمية جنيه', 'ميتين وخمسين جنيه', 'خمسين جنيه']) assert.equal(validateBrandReply(text, allowed).reason, 'price_not_allowed', text);
for (const text of ['الضمان بـ 6 شهور', 'متاح بـ 3 ألوان', 'مقاس 42', 'رقم الطلب 4521']) assert.equal(validateBrandReply(text, allowed).ok, true, text);
// Round 2: whole amounts, word prices in every currency, and digit groups that are not phones.
assert.equal(validateBrandReply('3 آلاف و500 جنيه', { allowedPrices: [3000, 500], allowedPhones: [] }).reason, 'price_not_allowed', 'not 3000 + 500');
assert.equal(validateBrandReply('3 آلاف و500 جنيه', { allowedPrices: [3500], allowedPhones: [] }).ok, true);
assert.equal(validateBrandReply('من 3-5 آلاف جنيه', { allowedPrices: [3000, 5000], allowedPhones: [] }).ok, true);
for (const text of ['تسعمية ج', 'تسعمية EGP', 'تسعمية LE', 'تسعمية جنية']) assert.equal(validateBrandReply(text, allowed).reason, 'price_not_allowed', text);
for (const text of ['التوصيل 2026/10/19 10 الصبح', 'مقاس 02/36/38/40/42', 'رقم الطلب 2026101910', 'رقم الطلب 20233334444', 'مقاس 42 / 450 جنيه']) assert.equal(validateBrandReply(text, allowed).ok, true, text);
assert.equal(validateBrandReply('20.500 - 30.000 جنيه', { allowedPrices: [20500, 30000], allowedPhones: [] }).ok, true);
const delivery = collectAllowedNumbers(['التوصيل 50 جنيه']);
assert.equal(validateBrandReply('التوصيل بـ 50 جنيه', { allowedPrices: delivery.prices, allowedPhones: delivery.phones }).ok, true);
console.log('✓ brand reply exact prices (all forms), quantity exceptions, local + international phones, quality and length');
