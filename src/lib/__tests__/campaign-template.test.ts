/**
 * راسم قوالب حملات البوابة.
 *
 * Run: npx tsx src/lib/__tests__/campaign-template.test.ts
 *
 * الاختبارات دي مركّزة على 3 أنواع باگ اتكررت في المشروع ده قبل كده:
 *  1. حشو مكان بيانات ناقصة («أهلاً يا ») — بيخلي الرسالة تبان آلية فورًا.
 *  2. افتراضات إنجليزية على نص عربي (`\b`, تقسيم بالكلمات).
 *  3. عشوائية مش قابلة للتكرار — المعاينة بتوري حاجة والعميل بياخد حاجة تانية.
 */

import assert from 'node:assert';
import {
  renderCampaignMessage, cleanFirstName, seededRandom, toArabicDigits,
  validateVariant, estimateMaxLength, CAPTION_MAX_LENGTH,
} from '../gateway/campaign-template';
import type { GatewayCampaignVariant } from '../types/gateway-campaigns';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const V = (text: string, buttons: string[] = []): GatewayCampaignVariant =>
  ({ id: 'v1', text, buttons });

console.log('\n── تنضيف الاسم ──');

ok('بياخد الاسم الأول من اسم كامل', () => {
  assert.strictEqual(cleanFirstName('محمد أحمد عبد الله'), 'محمد');
});

ok('بيعدّي الألقاب ويوصل للاسم', () => {
  assert.strictEqual(cleanFirstName('م. أحمد سمير'), 'أحمد');
  assert.strictEqual(cleanFirstName('دكتور هالة'), 'هالة');
  assert.strictEqual(cleanFirstName('Eng Mohamed'), 'Mohamed');
});

ok('بيرفض الأرقام والأسماء الوهمية', () => {
  assert.strictEqual(cleanFirstName('201012345678'), null);
  assert.strictEqual(cleanFirstName('+20 100 123 4567'), null);
  assert.strictEqual(cleanFirstName('عميل واتساب (بلا رقم)'), null);
  assert.strictEqual(cleanFirstName('بدون اسم'), null);
  assert.strictEqual(cleanFirstName(''), null);
  assert.strictEqual(cleanFirstName(null), null);
});

ok('بيرفض الأسماء الإعلانية', () => {
  assert.strictEqual(cleanFirstName('شركة النور للخدمات'), null);
  assert.strictEqual(cleanFirstName('خصم ٥٠٪ اتصل'), null);
  assert.strictEqual(cleanFirstName('www.example.com'), null);
});

ok('بيشيل الإيموجي ويسيب الاسم', () => {
  assert.strictEqual(cleanFirstName('🌹 سارة 🌹'), 'سارة');
  assert.strictEqual(cleanFirstName('Ahmed ❤️'), 'Ahmed');
});

ok('بيرفض اللي بقى رموز بس بعد التنضيف', () => {
  assert.strictEqual(cleanFirstName('🌹🌹🌹'), null);
  assert.strictEqual(cleanFirstName('...'), null);
  assert.strictEqual(cleanFirstName('م.'), null); // لقب لوحده
});

ok('التشكيل جزء من الاسم مش بيتشال', () => {
  const r = cleanFirstName('مُحَمَّد');
  assert.ok(r && r.length >= 2, `expected a name, got ${r}`);
});

console.log('\n── البلوك الاختياري: مفيش حشو ──');

ok('الاسم موجود → البلوك بيفضل', () => {
  const r = renderCampaignMessage({
    variant: V('أهلاً ((يا {{الاسم}}))، عندنا عرض النهاردة'),
    salutation: 'حضرتك', rawName: 'أحمد', seed: 's1',
  });
  assert.strictEqual(r.text, 'أهلاً يا أحمد، عندنا عرض النهاردة');
  assert.strictEqual(r.usedName, true);
});

ok('الاسم مش موجود → البلوك كله بيتشال، ومفيش «يا» شاردة', () => {
  const r = renderCampaignMessage({
    variant: V('أهلاً ((يا {{الاسم}}))، عندنا عرض النهاردة'),
    salutation: 'حضرتك', rawName: '201012345678', seed: 's1',
  });
  assert.strictEqual(r.text, 'أهلاً، عندنا عرض النهاردة');
  assert.strictEqual(r.usedName, false);
  assert.ok(!r.text.includes('يا،'), 'مايصحش تفضل «يا» من غير اسم');
  assert.ok(!/\s{2,}/.test(r.text), 'مايصحش يفضل فراغ مزدوج');
});

ok('متغيّر عريان من غير بلوك → فاضي + تنضيف المسافات', () => {
  const r = renderCampaignMessage({
    variant: V('أهلاً {{الاسم}} معاك cveeez'),
    salutation: null, rawName: null, seed: 's1',
  });
  assert.strictEqual(r.text, 'أهلاً معاك cveeez');
});

ok('اللقب بيتحط مكانه', () => {
  const r = renderCampaignMessage({
    variant: V('{{اللقب}} محتاج سيرة ذاتية؟'),
    salutation: 'سيادتك', rawName: null, seed: 's1',
  });
  assert.strictEqual(r.text, 'سيادتك محتاج سيرة ذاتية؟');
});

console.log('\n── البدائل (spintax) ──');

ok('بيختار بديل واحد بس', () => {
  const r = renderCampaignMessage({
    variant: V('[أهلاً|إزيك|مساء الفل] بيك'),
    salutation: null, rawName: null, seed: 'x',
  });
  assert.ok(['أهلاً بيك', 'إزيك بيك', 'مساء الفل بيك'].includes(r.text), r.text);
});

ok('نفس البذرة = نفس النتيجة بالحرف (المعاينة = المُرسَل)', () => {
  const mk = (seed: string) => renderCampaignMessage({
    variant: V('[أهلاً|إزيك|مساء الفل]((يا {{الاسم}}))، [عندنا|نزلنا] عرض'),
    salutation: null, rawName: 'منى', seed,
  }).text;
  assert.strictEqual(mk('seed-A'), mk('seed-A'));
  assert.strictEqual(mk('seed-A'), mk('seed-A'));
});

ok('بذور مختلفة بتنتج تنوّع فعلي', () => {
  const variants = new Set<string>();
  for (let i = 0; i < 60; i++) {
    variants.add(renderCampaignMessage({
      variant: V('[أهلاً|إزيك|مساء الفل] [يا فندم|يا باشا|يا أستاذ]'),
      salutation: null, rawName: null, seed: `s${i}`,
    }).text);
  }
  assert.ok(variants.size >= 5, `تنوّع ضعيف: ${variants.size} شكل بس`);
});

ok('قوس عادي من غير | مش بيتحسب بديل', () => {
  const r = renderCampaignMessage({
    variant: V('السعر [مهم] جداً'), salutation: null, rawName: null, seed: 's',
  });
  assert.strictEqual(r.text, 'السعر [مهم] جداً');
});

console.log('\n── الأزرار النصية ──');

ok('بترقّم بأرقام هندية عربية', () => {
  assert.strictEqual(toArabicDigits(1), '١');
  assert.strictEqual(toArabicDigits(12), '١٢');
  const r = renderCampaignMessage({
    variant: V('عرض', ['ابدأ', 'السعر', 'كلمني']),
    salutation: null, rawName: null, seed: 's',
  });
  assert.ok(r.text.includes('١) ابدأ'), r.text);
  assert.ok(r.text.includes('٢) السعر'), r.text);
  assert.ok(r.text.includes('٣) كلمني'), r.text);
});

ok('مفيش أزرار = مفيش بلوك زيادة', () => {
  const r = renderCampaignMessage({ variant: V('عرض'), salutation: null, rawName: null, seed: 's' });
  assert.strictEqual(r.text, 'عرض');
});

ok('أزرار فاضية بتتشال', () => {
  const r = renderCampaignMessage({
    variant: V('عرض', ['ابدأ', '  ', '']), salutation: null, rawName: null, seed: 's',
  });
  assert.ok(r.text.endsWith('١) ابدأ'), r.text);
});

console.log('\n── الفحص قبل الحفظ ──');

ok('نص فاضي = خطأ', () => {
  const issues = validateVariant(V(''), { hasImage: false });
  assert.ok(issues.some((i) => i.level === 'error'));
});

ok('متغيّر مش معروف = خطأ', () => {
  const issues = validateVariant(V('أهلاً {{المدينة}}'), { hasImage: false });
  assert.ok(issues.some((i) => i.level === 'error' && i.message.includes('المدينة')), JSON.stringify(issues));
});

ok('أقواس مش متوازنة = خطأ', () => {
  const issues = validateVariant(V('أهلاً ((يا {{الاسم}}'), { hasImage: false });
  assert.ok(issues.some((i) => i.level === 'error' && i.message.includes('متوازنة')));
});

ok('بلوك ملزوق بالكلمة اللي قبله = تحذير', () => {
  const bad = validateVariant(V('أهلاً((يا {{الاسم}}))'), { hasImage: false });
  assert.ok(bad.some((i) => i.level === 'warning' && i.message.includes('مسافة قبل')), JSON.stringify(bad));
  // والشكل الصح مايحذّرش
  const good = validateVariant(V('أهلاً ((يا {{الاسم}}))'), { hasImage: false });
  assert.ok(!good.some((i) => i.message.includes('مسافة قبل')));
  // ودي هي النتيجة اللي التحذير بيمنعها
  const r = renderCampaignMessage({
    variant: V('أهلاً((يا {{الاسم}}))'), salutation: null, rawName: 'أحمد', seed: 's',
  });
  assert.strictEqual(r.text, 'أهلاًيا أحمد');
});

ok('رابط = تحذير مش خطأ', () => {
  const issues = validateVariant(V('شوف https://x.com'), { hasImage: false });
  assert.ok(issues.some((i) => i.level === 'warning' && i.message.includes('رابط')));
  assert.ok(!issues.some((i) => i.level === 'error'));
});

ok('كابشن أطول من الحد مع صورة = خطأ', () => {
  const long = 'ا'.repeat(CAPTION_MAX_LENGTH + 50);
  const withImage = validateVariant(V(long), { hasImage: true });
  const noImage = validateVariant(V(long), { hasImage: false });
  assert.ok(withImage.some((i) => i.level === 'error'), 'المفروض يرفض مع صورة');
  assert.ok(!noImage.some((i) => i.level === 'error'), 'من غير صورة المفروض يعدّي');
});

ok('تقدير الطول بياخد أطول بديل مش أقصره', () => {
  const short = estimateMaxLength(V('[أ|بببببببببب]'));
  assert.ok(short >= 10, `expected >=10, got ${short}`);
});

console.log('\n── العشوائية ──');

ok('seededRandom حتمي وفي المدى [0,1)', () => {
  const a = seededRandom('k'); const b = seededRandom('k');
  for (let i = 0; i < 20; i++) {
    const v = a();
    assert.strictEqual(v, b());
    assert.ok(v >= 0 && v < 1, `out of range: ${v}`);
  }
});

ok('بذور مختلفة = تسلسلات مختلفة', () => {
  assert.notStrictEqual(seededRandom('a')(), seededRandom('b')());
});

console.log(`\n✅ ${passed} اختبار عدّى\n`);
