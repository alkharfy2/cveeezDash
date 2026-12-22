import './sanad-test-guard';
import assert from 'node:assert/strict';
import * as copy from '../sanad/funnel/copy';
import { answerCustomer, safeAnswer, type SalesQuestion } from '../sanad/funnel/sales-answer';
import type { SanadLlmProvider, SanadStructuredRequest } from '../sanad/llm/types';

const input: SalesQuestion = { question: 'يعني أنا هدفع فلوس', step: 'offer', customer: ['المجال: خدمة عملاء وكول سنتر', 'المدينة: الجيزة'],
  jobs: ['Customer Service Agent — in Arabic: خدمة عملاء وكول سنتر — شركة النيل — الجيزة'],
  facts: [...copy.SALES_FACTS, 'جرّب أسبوع بـ250 جنيه', 'سند خدمة عملاء — 900 جنيه لمدة 30 يوم', 'لو بعتنالك فيه أقل من 7 وظايف مناسبة، بنمدّه أسبوع كمان مجانًا.'] };

function provider(json: unknown, seen: SanadStructuredRequest<unknown>[] = []): SanadLlmProvider {
  return { id: 'fake', model: 'fake', trainsOnInputs: false, testOnly: true, async structured(req) { seen.push(req); return { json }; } };
}
const ask = (json: unknown, seen?: SanadStructuredRequest<unknown>[]) => answerCustomer({ providers: [provider(json, seen)], env: {} }, input, { dataClass: 'customer' });

(async () => {
  const good = 'أيوه، المتابعة باشتراك، وأقل تجربة أسبوع بـ250 جنيه. الترشيحات الأولية كانت مجانًا.';
  const seen: SanadStructuredRequest<unknown>[] = [];
  assert.deepEqual(await ask({ kind: 'answer', textAr: good }, seen), { kind: 'answer', text: good });
  assert.equal(seen[0].dataClass, 'customer'); assert.ok(seen[0].user.includes('250 جنيه')); assert.ok(seen[0].user.includes('<<<MESSAGE>>>\nيعني أنا هدفع فلوس\n<<<END>>>'));
  assert.ok((seen[0].thinkingBudget ?? 512) < 512, 'short answers do not buy the full thinking cap');
  for (const kind of ['noted', 'goodbye', 'subscribe', 'staff'] as const) assert.deepEqual(await ask({ kind, textAr: 'أي كلام' }), { kind, text: '' }, 'only an answer carries model text');
  assert.equal(await ask({ kind: 'answer', textAr: '' }), null); assert.equal(await ask({ kind: 'other', textAr: good }), null);
  console.log('✓ the model words an answer from supplied facts; every other kind is a fixed reply');

  for (const honest of ['مفيش ضمان للتعيين لأنه قرار الشركة.', 'التعيين مش بنقدر نضمنه، بس بندوّرلك كل يوم عمل.', 'الأسبوع بـ٢٥٠ جنيه، ولو أقل من ٧ وظايف بنمدّه.',
    'موضوع الخصم الفريق هو اللي يرد عليك فيه.', 'سياسة استرجاع الفلوس عند الفريق.', 'الوظيفة في شركة النيل في الجيزة.']) assert.equal(safeAnswer(honest, input), honest, honest);
  for (const [why, bad] of [
    ['a price nobody set', 'ممكن تبدأ بـ199 جنيه بس.'], ['a phone', 'كلّمنا على 01012345678 وهنساعدك.'], ['a link', 'ادخل على example.com وسجّل بياناتك.'],
    ['a promise', 'متقلقش هتشتغل خلال أسبوع أكيد.'], ['a guarantee', 'الشغل مضمون معانا إن شاء الله.'], ['a discount', 'هعملك خصم حلو لو اشتركت دلوقتي.'],
    ['a refund', 'هنرجعلك فلوسك لو مش عاجبك الشغل.'], ['a payment method', 'حوّل على فودافون كاش وابعت الصورة.'], ['not Arabic', 'You can start with the weekly plan today.'], ['too long', 'كلام '.repeat(120)],
  ] as const) assert.equal(safeAnswer(bad, input), null, why);
  console.log('✓ prices, promises, refunds, discounts, contacts and payment methods never come from the model');

  const facts = copy.SALES_FACTS.join('\n');
  assert.ok(!/[0-9٠-٩]{2,}/u.test(facts), 'prices live in the owner plans, not in the facts'); assert.ok(!facts.includes('خصم'));
})().catch(error => { console.error(error); process.exit(1); });
