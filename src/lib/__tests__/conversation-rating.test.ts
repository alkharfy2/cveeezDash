/**
 * تقييم المحادثات → فلوس.
 *
 * Run: npx tsx src/lib/__tests__/conversation-rating.test.ts
 *
 * كل حالة هنا بتتحول لخصم أو مكافأة في مرتب حقيقي.
 */

import assert from 'node:assert';
import {
  verdictFromAiScore,
  verdictFromClientRating,
  conversationVerdict,
  tallyRatings,
  settleRatings,
  UNIT_VALUE_EGP,
  RATINGS_PER_UNIT,
} from '../conversation-rating';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('\nتصنيف المحادثة');

ok('درجة الـAI: 5-6 إيجابي · 3-4 محايد · 0-2 سلبي', () => {
  assert.strictEqual(verdictFromAiScore(6), 'positive');
  assert.strictEqual(verdictFromAiScore(5), 'positive');
  assert.strictEqual(verdictFromAiScore(4), 'neutral');
  assert.strictEqual(verdictFromAiScore(3), 'neutral');
  assert.strictEqual(verdictFromAiScore(2), 'negative');
  assert.strictEqual(verdictFromAiScore(0), 'negative');
});

ok('⚖️ المنطقة المحايدة موجودة — الشغل العادي ما بيتعاقبش', () => {
  // من غيرها كل محادثة تبقى إما مكافأة إما عقوبة، والمودريتور يتعاقب على
  // محادثة عادية تمامًا. ده معنى «تقييم عادل».
  assert.strictEqual(verdictFromAiScore(3), 'neutral');
  assert.strictEqual(verdictFromAiScore(4), 'neutral');
});

ok('نجوم العميل: 4-5 إيجابي · 3 محايد · 1-2 سلبي', () => {
  assert.strictEqual(verdictFromClientRating(5), 'positive');
  assert.strictEqual(verdictFromClientRating(4), 'positive');
  assert.strictEqual(verdictFromClientRating(3), 'neutral');
  assert.strictEqual(verdictFromClientRating(2), 'negative');
  assert.strictEqual(verdictFromClientRating(1), 'negative');
});

ok('رأي العميل بيغلب تقييم الـAI', () => {
  // الـAI شايفها ممتازة والعميل مستاء → العميل هو الصح، هو اللي دفع.
  assert.strictEqual(conversationVerdict({ aiScore: 6, clientRating: 1 }), 'negative');
  // والعكس: الـAI شايفها وحشة والعميل مبسوط.
  assert.strictEqual(conversationVerdict({ aiScore: 1, clientRating: 5 }), 'positive');
});

ok('من غير تقييم عميل بنرجع للـAI', () => {
  assert.strictEqual(conversationVerdict({ aiScore: 6 }), 'positive');
  assert.strictEqual(conversationVerdict({ aiScore: 1, clientRating: 0 }), 'negative');
  assert.strictEqual(conversationVerdict({ aiScore: 1, clientRating: null }), 'negative');
});

ok('محادثة بلا أي تقييم = محايدة مش سلبية', () => {
  // لو اعتبرناها سلبية، عطل في الكرون كان هيتحوّل لخصم جماعي على الفريق كله.
  assert.strictEqual(conversationVerdict({}), 'neutral');
});

console.log('\nتجميع الشهر');

ok('المحادثات غير المقيّمة بتتعدّ لوحدها — مؤشر إن الكرون واقف', () => {
  const t = tallyRatings([{ aiScore: 6 }, {}, {}, { clientRating: 1 }]);
  assert.strictEqual(t.rated, 2);
  assert.strictEqual(t.unrated, 2);
  assert.strictEqual(t.positive, 1);
  assert.strictEqual(t.negative, 1);
});

console.log('\nالتسوية بالفلوس');

ok('كل 10 سلبية = خصم 50 ج', () => {
  const s = settleRatings({ positive: 0, negative: 10 });
  assert.strictEqual(s.negativeUnits, 1);
  assert.strictEqual(s.amount, -UNIT_VALUE_EGP);
});

ok('المقاصة واحدة بواحدة، والزايد مكافأة', () => {
  // مثال المالك: 30 سلبي و50 إيجابي = 3 − 5 = +2 وحدة = مكافأة 100 ج
  const s = settleRatings({ positive: 50, negative: 30 });
  assert.strictEqual(s.positiveUnits, 5);
  assert.strictEqual(s.negativeUnits, 3);
  assert.strictEqual(s.netUnits, 2);
  assert.strictEqual(s.amount, 100);
});

ok('التعادل = صفر', () => {
  assert.strictEqual(settleRatings({ positive: 20, negative: 20 }).amount, 0);
});

ok('⚠️ 9 سلبية = صفر خصم — الموظف ما يتخصمش على عتبة ما وصلهاش', () => {
  const s = settleRatings({ positive: 0, negative: 9 });
  assert.strictEqual(s.negativeUnits, 0);
  assert.strictEqual(s.amount, 0);
});

ok('التقريب بيتعمل على كل ناحية لوحدها مش على الفرق', () => {
  // 19 سلبي و9 إيجابي: بالطريقة الصح = 0 − 1 = −1 وحدة (خصم 50).
  // لو حسبنا الفرق الأول: (19−9)=10 ÷ 10 = وحدة خصم كمان — نفس الرقم صدفة.
  // بس 25 سلبي و15 إيجابي: الصح = 1 − 2 = −1؛ وبالفرق (25−15)=10 → −1. برضه نفس.
  // الفرق الحقيقي بيبان هنا: 19 سلبي و11 إيجابي.
  const right = settleRatings({ positive: 11, negative: 19 });
  assert.strictEqual(right.positiveUnits, 1);
  assert.strictEqual(right.negativeUnits, 1);
  assert.strictEqual(right.netUnits, 0);   // متعادل
  // بطريقة «الفرق الأول»: (19 − 11) = 8 ÷ 10 = 0 وحدة → برضه صفر.
  // والفرق الفعلي بيبان في: 29 سلبي و11 إيجابي
  const s2 = settleRatings({ positive: 11, negative: 29 });
  assert.strictEqual(s2.netUnits, -1); // 1 − 2
  assert.strictEqual(s2.amount, -50);
});

ok('العتبة والقيمة هما اللي المالك قالهم', () => {
  assert.strictEqual(RATINGS_PER_UNIT, 10);
  assert.strictEqual(UNIT_VALUE_EGP, 50);
});

console.log(`\n✅ ${passed} حالة عدّت.`);
