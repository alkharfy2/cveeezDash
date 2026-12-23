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
    'التعيين مش مضمون لأنه قرار الشركة.', 'التعيين غير مضمون وقرار الشركة.', 'أنا مش بوعدك إنك هتشتغل، القرار للشركة.', 'المرتب بتحدده الشركة ومش موجود عندي.', 'مفيش ضمان إنك هتشتغل، القرار بيرجع للشركة.', 'الأسبوع بـ250 جنيه والشهر بـ900 جنيه.', '250 جنيه للأسبوع و900 للشهر.',
    'بعد الأسبوع ممكن تكمل بـ900 جنيه لمدة 30 يوم.', 'الترشيحات اللي وصلتك كانت مجانًا، والمتابعة نفسها مش مجانية.', 'بنمدّه أسبوع كمان مجانًا.',
    'مفيش ضمان إن الشركة هتكلمك.', 'بعد التجربة تدفع 900 جنيه في الشهر.', 'جرّب بـ250 جنيه وبندوّرلك كل يوم عمل.', 'الاشتراك اختياري والترشيحات مجانية.', 'لو وصلك أقل من 7 وظايف بنمدّهولك أسبوع زيادة مجانًا.',
    'بخصوص الخصم فده بيبقى من اختصاص الفريق، وممكن تجرّبي أسبوع بـ250 جنيه.', 'الخصم مسؤولية الفريق نفسه.',
    'بخصوص الخصم فده بيبقى مع الفريق هما اللي يقدرو يفيدوكي فيه.', 'القرار بيرجع للشركة نفسها.', 'الـ250 جنيه مقابل إني بجهّزلك CV مظبوط وبدوّرلك كل يوم عمل.', 'هتلاقي تفاصيل أول وظيفة في الترشيحات.',
    'موضوع الخصم الفريق هو اللي يرد عليك فيه.', 'سياسة استرجاع الفلوس عند الفريق.', 'موضوع الخصم بيرجع لقرار الفريق وهما اللي يقدّروا يفيدوكي فيه.', 'الوظيفة في شركة النيل في الجيزة.']) assert.equal(safeAnswer(honest, input), honest, honest);
  for (const [why, bad] of [
    ['a price nobody set', 'ممكن تبدأ بـ199 جنيه بس.'], ['a phone', 'كلّمنا على 01012345678 وهنساعدك.'], ['a link', 'ادخل على example.com وسجّل بياناتك.'],
    ['a promise', 'متقلقش هتشتغل خلال أسبوع أكيد.'], ['a guarantee', 'الشغل مضمون معانا إن شاء الله.'], ['a discount', 'هعملك خصم حلو لو اشتركت دلوقتي.'],
    ['a promise with «أول ما»', 'هتشتغل أول ما تشترك معانا.'], ['a promise with «لما»', 'لما تشترك هتشتغل على طول.'], ['a promise after a no', 'مش هتدفع تاني وهتشتغل قريب.'],
    ['a wallet spelt apart', 'حوّل على إنستا باي وابعت الصورة.'], ['an Arabic domain', 'اشترك من خلال سند.مصر دلوقتي.'], ['a job despite «مش محتاج»', 'مش محتاج خبرة عشان هنلاقيلك شغل بمرتب ثابت.'], ['reassurance', 'ماتقلقش هتشتغل بكرة.'], ['God willing', 'مش صعب ان شاء الله هتشتغل.'],
    ['the price back', 'لو مشتغلتش هنرجعلك تمن الاشتراك.'], ['an approved discount', 'الفريق وافق على خصم ليك.'], ['the returning price', 'أول شهر ليك بـ750 جنيه من غير تجديد.'], ['a duration as a bare price', 'الشهر بـ30 بس.'], ['a month for a week', 'الاشتراك بـ900 جنيه لمدة 7 أيام.'],
    ['a free subscription with «كمان»', 'الاشتراك مجاني وكمان بندوّرلك كل يوم.'], ['a free service', 'المتابعة كلها مجانًا مع الترشيحات.'],
    ['a duration as a price', 'الشهر بـ30 جنيه.'], ['an amount in words', 'الاشتراك بعشرة جنيه.'], ['a bare wrong price', 'الاشتراك بـ30.'], ['a promise after another no', 'مش محتاج خبرة هتشتغل أكيد.'],
    ['a start date', 'هتستلم الشغل السبت بمرتب ثابت.'], ['a good salary', 'هتبدأ الشغل بمرتب كويس.'], ['refund and discount', 'الفريق هيرجعلك فلوسك ويديك خصم.'], ['a secret', 'ابعتلي كلمة السر هنا.'], ['an unknown site', 'للتقديم ادخل على موقع الشركة jobs.zone وسجّل.'],
    ['a promise «من غير خبرة»', 'هتشتغل من غير خبرة عادي.'], ['a job found for them', 'هنلاقيلك شغل قريب من بيتك.'], ['a guarantee verb', 'سند بيضمنلك شغل كويس.'], ['a company call', 'الشركة هتكلمك بكرة الصبح.'],
    ['the month price for a week', 'الأسبوع بـ900 جنيه بس.'], ['the week price for a month', 'الاشتراك 250 جنيه في الشهر.'], ['the returning price for all', 'الاشتراك بـ750 جنيه.'],
    ['seven a day', 'هيوصلك 7 وظايف كل يوم.'], ['a free subscription', 'الاشتراك مجاني ليك النهارده.'], ['money back', 'لو مشتغلتش فلوسك بترجع.'], ['money back by the team', 'الفريق هيرجعلك فلوسك كلها.'],
    ['a discount by the team', 'الفريق هيعملك خصم حلو.'], ['a wallet with the team', 'حوّل فودافون كاش والفريق هيأكد.'],
    ['a refund', 'هنرجعلك فلوسك لو مش عاجبك الشغل.'], ['a payment method', 'حوّل على فودافون كاش وابعت الصورة.'], ['not Arabic', 'You can start with the weekly plan today.'], ['too long', 'كلام '.repeat(120)],
  ] as const) assert.equal(safeAnswer(bad, input), null, why);
  // A company or a title in the suggestions may look like a wallet or a site.
  const named = { ...input, jobs: ['Node.js Developer — فودافون — الجيزة'] };
  for (const honest of ['الوظيفة في فودافون في الجيزة.', 'أول وظيفة Node.js Developer في الجيزة.']) assert.equal(safeAnswer(honest, named), honest);
  assert.equal(safeAnswer('حوّل على فودافون كاش.', named), null); assert.equal(safeAnswer('حوّل على فودافون كاش.', { ...input, jobs: ['موظف فودافون كاش — الجيزة'] }), null);
  // Somebody who subscribed before gets the returning price in the facts, and no trial week.
  const returning = { ...input, facts: [...copy.SALES_FACTS, 'سند خدمة عملاء — تجديد الاشتراك 750 جنيه لمدة 30 يوم'] };
  assert.equal(safeAnswer('التجديد ليك بـ750 جنيه لمدة 30 يوم.', returning), 'التجديد ليك بـ750 جنيه لمدة 30 يوم.');
  assert.equal(safeAnswer('الأسبوع بـ250 جنيه.', returning), null); assert.equal(safeAnswer('الأسبوع بـ750 جنيه.', returning), null);
  console.log('✓ prices, promises, refunds, discounts, contacts and payment methods never come from the model');

  const facts = copy.SALES_FACTS.join('\n');
  assert.ok(!/[0-9٠-٩]{2,}/u.test(facts), 'prices live in the owner plans, not in the facts'); assert.ok(!facts.includes('خصم'));
})().catch(error => { console.error(error); process.exit(1); });
