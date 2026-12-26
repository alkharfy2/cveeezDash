import './sanad-test-guard';
import assert from 'node:assert/strict';
import * as copy from '../sanad/funnel/copy';
import { answerCustomer, reviewAnswer, safeAnswer, type SalesQuestion } from '../sanad/funnel/sales-answer';
import type { SanadLlmProvider, SanadStructuredRequest } from '../sanad/llm/types';

const input: SalesQuestion = { question: 'يعني أنا هدفع فلوس', step: 'offer', customer: ['المجال: خدمة عملاء وكول سنتر', 'المدينة: الجيزة'],
  jobs: ['Customer Service Agent — in Arabic: خدمة عملاء وكول سنتر — شركة النيل — الجيزة'],
  history: [], facts: [...copy.SALES_FACTS, ...copy.offerFactsAr({ trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: { jobs: 7, extensionAr: 'أسبوع' } }, month: { durationAr: 'شهر', priceEgp: 900 } })] };

function provider(json: unknown, seen: SanadStructuredRequest<unknown>[] = []): SanadLlmProvider {
  return { id: 'fake', model: 'fake', trainsOnInputs: false, testOnly: true, async structured(req) { seen.push(req); return { json }; } };
}
const ask = (json: unknown, seen?: SanadStructuredRequest<unknown>[]) => answerCustomer({ providers: [provider(json, seen)], env: {} }, input, { dataClass: 'customer' });

(async () => {
  const good = 'أيوه، المتابعة باشتراك، وأقل تجربة أسبوع بـ250 جنيه. الترشيحات الأولية كانت مجانًا.';
  const seen: SanadStructuredRequest<unknown>[] = [];
  assert.deepEqual(await ask({ kind: 'answer', textAr: good }, seen), { kind: 'answer', text: good, invite: true, by: 'fake' });
  assert.equal((await ask({ kind: 'answer', textAr: good, invite: false }) as { invite: boolean }).invite, false);
  assert.equal(seen[0].dataClass, 'customer'); assert.ok(seen[0].user.includes('250 جنيه')); assert.ok(seen[0].user.includes('<<<MESSAGE>>>\nيعني أنا هدفع فلوس\n<<<END>>>'));
  assert.ok((seen[0].thinkingBudget ?? 512) < 512, 'short answers do not buy the full thinking cap');
  for (const kind of ['noted', 'goodbye', 'subscribe', 'staff', 'discount', 'refund'] as const) assert.deepEqual(await ask({ kind, textAr: 'أي كلام' }), { kind, text: '', by: 'fake' }, 'only an answer carries model text');
  // A dropped wording says why, by code: neither the wording nor the question may travel with it.
  assert.deepEqual(await ask({ kind: 'answer', textAr: '' }), { kind: 'rejected', text: '', reason: 'form', by: 'fake' });
  assert.deepEqual(await ask({ kind: 'other', textAr: good }), { kind: 'rejected', text: '', reason: 'invalid_output' });
  assert.deepEqual(await ask({ kind: 'answer', textAr: 'ممكن تبدأ بـ199 جنيه بس.' }), { kind: 'rejected', text: '', reason: 'number', by: 'fake' });
  // «x» in place of an answer (Claude, 1 to 3 of 46 questions): asked again, of the other model when there is one.
  {
    const named = (id: string, replies: unknown[], calls: string[]): SanadLlmProvider => ({ ...provider(null), id, async structured() { calls.push(id); return { json: replies.length > 1 ? replies.shift() : replies[0] }; } });
    const again = async (...models: [string, unknown[]][]) => { const calls: string[] = []; const got = await answerCustomer({ providers: models.map(([id, replies]) => named(id, replies, calls)), env: {} }, input, { dataClass: 'customer' }); return [calls.join(), got.kind, got.by]; };
    const empty = { kind: 'answer', textAr: 'x', invite: true }, full = { kind: 'answer', textAr: good };
    assert.deepEqual(await again(['one', [empty]], ['two', [full]]), ['one,two', 'answer', 'two']);
    assert.deepEqual(await again(['one', [empty, full]]), ['one,one', 'answer', 'one']);
    assert.deepEqual(await again(['one', [empty]], ['two', [empty]]), ['one,two', 'rejected', 'two']);
    assert.deepEqual(await again(['one', [{ kind: 'answer', textAr: 'ممكن تبدأ بـ199 جنيه بس.' }]], ['two', [full]]), ['one,one', 'rejected', 'one']);
    // Dec 26: «ادفع لما اتقبل في الوظيفه صح» got «ممكن تكتبها بطريقة تانية؟», because the guard dropped the only wording. At every step the model hears why and writes it once more.
    const late = { kind: 'answer', textAr: 'أيوه، هتدفع بعد ما تشتغل.' }, asked: string[] = [];
    for (const step of ['offer', 'describe_work', 'confirm_card', 'search'] as const) {
      const replies = [late, full], twice: SanadLlmProvider = { ...provider(null), async structured(req) { asked.push(req.user); return { json: replies.shift() }; } };
      assert.deepEqual(await answerCustomer({ providers: [twice], env: {} }, { ...input, step }, { dataClass: 'customer' }), { kind: 'answer', text: good, invite: true, by: 'fake' }, step);
    }
    assert.ok(!asked[0].includes('WAS NOT SENT')); assert.match(asked[1], /WAS NOT SENT, because it named paying together with being hired/);
    // After a «لا» the price is not said again unless they ask; when there is no better wording, the true one stands.
    const sells = { kind: 'answer', textAr: 'معاك حق تحذر. ولو حابب تجرب، أسبوع بـ250 جنيه.' }, calm = { kind: 'answer', textAr: 'معاك حق تحذر، وسند مش بيبيع وظيفة.' };
    const afterNo = async (question: string, customer: string[], ...replies: unknown[]) => (await answerCustomer({ providers: [{ ...provider(null), async structured() { return { json: replies.shift() }; } }], env: {} }, { ...input, question, customer }, { dataClass: 'customer' })).text;
    assert.equal(await afterNo('مش محتاج واحد نصاب', [copy.SAID_NO_FACT], sells, calm), calm.textAr); assert.equal(await afterNo('مش محتاج واحد نصاب', [], sells, calm), sells.textAr);
    assert.equal(await afterNo('طب بكام؟', [copy.SAID_NO_FACT], sells, calm), sells.textAr); assert.equal(await afterNo('مش محتاج واحد نصاب', [copy.SAID_NO_FACT], sells, late), sells.textAr);
    const bare = { kind: 'answer', textAr: 'معاك حق تحذر. والأسبوع بـ250 بس.' }; assert.equal(await afterNo('مش محتاج واحد نصاب', [copy.SAID_NO_FACT], bare, calm), calm.textAr);
    // Other words were asked for, never another reading of the message: a «subscribe» would open the payment for somebody who said no.
    for (const kind of ['subscribe', 'goodbye', 'staff', 'discount']) { assert.equal(await afterNo('مش محتاج واحد نصاب', [copy.SAID_NO_FACT], sells, { kind }), sells.textAr, kind); assert.deepEqual(await again(['one', [late, { kind }]]), ['one,one', 'rejected', 'one'], kind); }
    // Nor under an «x»: the first reading of the message stands.
    for (const kind of ['subscribe', 'goodbye']) assert.deepEqual(await again(['one', [empty, { kind }]]), ['one,one', 'rejected', 'one'], kind);
    // Naming the subscription or their pocket asks for no price.
    for (const question of ['مش مطمن للاشتراك ده', 'معيش فلوس والله']) assert.equal(await afterNo(question, [copy.SAID_NO_FACT], sells, calm), calm.textAr, question);
    for (const question of ['هو الاشتراك كام', 'يعني لازم ادفع؟', 'الاشتراك بيكون ازاي']) assert.equal(await afterNo(question, [copy.SAID_NO_FACT], sells, calm), sells.textAr, question);
    // One message costs three requests at most.
    assert.deepEqual(await again(['one', [empty, late, empty, full]]), ['one,one,one', 'rejected', 'one']);
    // Nobody answers the second time: the first verdict stands, it is not «the service is down».
    const once: SanadLlmProvider = { ...provider(null), async structured(req) { if (req.user.includes('WAS NOT SENT')) throw new Error('down'); return { json: late }; } };
    assert.deepEqual(await answerCustomer({ providers: [once], env: {} }, input, { dataClass: 'customer' }), { kind: 'rejected', text: '', reason: 'staff_only', by: 'fake' });
  }
  const talk: SanadStructuredRequest<unknown>[] = [];
  await answerCustomer({ providers: [provider({ kind: 'answer', textAr: good }, talk)], env: {} }, { ...input, history: [{ q: 'ليه\nبفلوس', a: 'عشان البحث.' }] }, { dataClass: 'customer' });
  assert.ok(talk[0].user.includes('HISTORY:\n- customer: ليه بفلوس\n- you: عشان البحث.'), 'the model sees what was already said'); assert.ok(seen[0].user.includes('HISTORY:\n- (none)'));
  console.log('✓ the model words an answer from supplied facts; every other kind is a fixed reply');

  for (const honest of ['مفيش ضمان للتعيين لأنه قرار الشركة.', 'التعيين مش بنقدر نضمنه، بس بندوّرلك كل يوم عمل.', 'الأسبوع بـ٢٥٠ جنيه، ولو أقل من ٧ وظايف بنمدّه.',
    'التعيين مش مضمون لأنه قرار الشركة.', 'التعيين غير مضمون وقرار الشركة.', 'أنا مش بوعدك إنك هتشتغل، القرار للشركة.', 'المرتب بتحدده الشركة ومش موجود عندي.', 'مفيش ضمان إنك هتشتغل، القرار بيرجع للشركة.', 'الأسبوع بـ250 جنيه والشهر بـ900 جنيه.', '250 جنيه للأسبوع و900 للشهر.',
    'بعد الأسبوع ممكن تكمل بـ900 جنيه لمدة 30 يوم.', 'الترشيحات اللي وصلتك كانت مجانًا، والمتابعة نفسها مش مجانية.', 'لو وصلك أقل من 7 وظايف، بنمدّه أسبوع كمان مجانًا.',
    'مفيش ضمان إن الشركة هتكلمك.', 'بعد التجربة تدفع 900 جنيه في الشهر.', 'جرّب بـ250 جنيه وبندوّرلك كل يوم عمل.', 'الاشتراك اختياري والترشيحات مجانية.', 'لو وصلك أقل من 7 وظايف بنمدّهولك أسبوع زيادة مجانًا.',
    'القرار بيرجع للشركة نفسها.', 'الـ250 جنيه مقابل إني بجهّزلك CV مظبوط وبدوّرلك كل يوم عمل.', 'هتلاقي تفاصيل أول وظيفة في الترشيحات.', 'الوظيفة في شركة النيل في الجيزة.',
    // Refused before v2, though true (third Codex review).
    'هتلاقي عندنا فرص شغل في مجالك.', 'لو أقل من 7 وظايف هنمد الاشتراك أسبوع مجاني.', 'لأ، مش كل أسبوع بتدفع، الـ250 جنيه مرة واحدة بس.', 'أقل تجربة أسبوع واحد بس بـ250 جنيه وتشوف بنفسك.', 'بتدفع 250 جنيه مرة واحدة للأسبوع كله.',
    'الـ250 جنيه دي مش كل شهر.', 'تقدر تدوّر لوحدك مجانًا، والفرق إن سند بيوفّر وقتك.', 'خد وقتك وفكّر، وده موقعنا cveeez.net لو حابب تطمّن.', 'الفرص في أسيوط محدودة، وأغلبها في القاهرة والجيزة.', 'هرد عليك في أي سؤال عن الاشتراك.',
    'ترددك في الاشتراك مفهوم.', 'بيانات التواصل على موقعنا cveeez.net.', 'أقل مدة أسبوع بـ250 جنيه، والقرار يرجعلك تمامًا.', 'أي حد بيطلب فلوس ويقولك وظيفة مضمونة بيكون نصب، وسند مش بيبيع شغل.', 'معنديش رقم للي اشتغلوا، لأن التعيين قرار الشركات.',
    'لأن أي حد بيطلب فلوس مقابل تعيين مضمون ده نصب.', 'التعيين مش مضمون ومفيش حد يقدر يضمنه.', 'أي حد بيطلب فلوس مقابل وظيفة يبقى نصب.', 'شهر بـ900 جنيه لو حابب مدة أطول، أو أسبوع بـ250.', 'اكتب «شغل مبيعات في طنطا» وأدوّرلك فيها مجانًا دلوقتي.']) assert.equal(safeAnswer(honest, input), honest, honest);
  // #176: before the offer the search and the check are the free part, their own hours may be repeated, and no use of their data is called the only one.
  const at = (step: SalesQuestion['step'], question = 'هو الموضوع ده بفلوس؟') => ({ ...input, step, question });
  for (const step of ['search', 'jobs', 'consent'] as const) for (const free of ['البحث مجاني، ومش هتدفع حاجة دلوقتي.', 'التحليل ده بيتعمل مجانًا قبل أي اشتراك.']) {
    assert.equal(safeAnswer(free, at(step)), free, free); assert.equal(safeAnswer(free, at('offer')), null, `only before the offer: ${free}`);
  }
  assert.equal(safeAnswer('البحث كل يوم مجانًا مع الاشتراك.', at('search')), null, 'the daily search is paid at every step');
  const early = 'فاهمك، لازم ترجعي قبل الساعة 4 عشان الأولاد.'; assert.equal(safeAnswer(early, at('jobs', 'لازم ارجع قبل ٤ عشان العيال')), early); assert.equal(safeAnswer(early, at('jobs', 'معايا عيال')), null);
  // Dec 26: a promise of the daily search to somebody with no subscription.
  for (const promise of ['أنا هدوّر كل يوم عمل على شغل الأمن في القاهرة.', 'ولو لقيت حاجة مناسبة أوصّلهالك هنا.', 'أول ما ينزل إعلان مناسب هبعتهولك.', 'هدوّرلك في القاهرة كل يوم.', 'كل يوم هدوّرلك على شغل مناسب ليك.', 'هبعتلك أول ما ينزل إعلان مناسب ليك.', 'هبحثلك كل يوم عن شغل مناسب.', 'هدوّرلك كل يوم من غير اشتراك.', 'مش لازم تشترك عشان هدورلك كل يوم.', 'بلغني بمحافظتك وهدورلك كل يوم.', 'هدورلك كل يوم حتى لو ما اشتركتش.', 'مش بس هدوّرلك كل يوم، هكتبلك كمان.', 'بنبحث في مواقع التوظيف وهدورلك كل يوم.']) for (const step of ['search', 'jobs', 'consent'] as const) assert.deepEqual(reviewAnswer(promise, at(step, 'مفيش حاجة مفيدة')), { rejected: 'later_promise' }, promise);
  for (const fine of ['سند بيدوّر على الوظايف في أكتر من موقع كل يوم عمل.', 'اكتبلي الشغل والمحافظة وأدوّرلك فيها مجانًا.', 'الوظايف اللي فوق نزلتها شركات.', 'التقديم بيتعمل بعد ما تختار الوظيفة.', 'لو لقيت وظيفة تعجبك ابعتلي رقمها.', 'لو تحب أبلّغك أول ما ينزل إعلان مناسب، اكتب «بلّغني».', 'هبعتلك أقرب الوظايف لما تكتب المحافظة.', 'مش هبحثلك كل يوم.', 'مش هبعتلك أول ما ينزل إعلان.', 'كل يوم عمل بنبحث في مواقع التوظيف.']) assert.equal(safeAnswer(fine, at('jobs', 'مفيش حاجة مفيدة')), fine, fine);
  const theirCv = 'الـCV بيتكتب من خبرتك الحقيقية بس، وانت بتراجعه.'; assert.equal(safeAnswer(theirCv, at('search')), theirCv);
  const only = 'بياناتك بنستخدمها بس عشان نفحص الـCV بتاعك.'; assert.equal(safeAnswer(only, at('consent')), null, 'the companies are a use too');
  // The search does not follow hours, and the open question stands right under the answer.
  for (const claim of ['وده مهم عشان نختار شغل يناسب وقتك.', 'هدوّرلك على حاجة مناسبة لمواعيدك.', 'هنعرض عليكي وظايف على قد ظروفك.', 'وده اللي هيخلي البحث يركز على الوظايف اللي تقدري تبدي فيها.', 'سند بيعرض عليكي الوظايف اللي فيها التفاصيل دي واضحة.']) assert.equal(safeAnswer(`فاهمك. ${claim}`, at('search', 'لازم ارجع بدري')), null, claim);
  assert.equal(safeAnswer('فهمت إن ظروفك صعبة. اكتبي المجال والمحافظة اللي تحبيهم، وأنا هدوّرلك.', at('search', 'ظروفي صعبة')), 'فهمت إن ظروفك صعبة.');
  for (const fine of ['تقدر تبعت فويس عادي، بسمعه وبفهمه.', 'المواعيد بتتكتب في كل إعلان لو الشركة قالتها.', 'لو مش عايز كده، اكتب «مش عايز ذكاء اصطناعي».']) assert.equal(safeAnswer(fine, at('search')), fine, fine);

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
    // Passed before v2 (third Codex review).
    ['the week price for 30 days', 'جرّب 30 يوم بـ250 جنيه.'], ['money back in other words', 'لو مش مرتاح هنردلك فلوسك.'], ['a discount after asking', 'كلّم الفريق وهيظبطلك خصم.'], ['a wallet named Fawry', 'ادفع عن طريق فوري وابعت الصورة.'], ['a free trial', 'أسبوع التجربة مجاني خالص.'],
    ['their job', 'هتلاقي شغلك معانا بسرعة.'], ['a good salary with «و»', 'الشركة كبيرة والمرتب كويس.'], ['the team on discounts', 'موضوع الخصم الفريق هو اللي يرد عليك فيه.'], ['half now', 'ادفع نص المبلغ دلوقتي والباقي بعدين.'],
    ['false hurry', 'العرض ده لحد النهاردة بس.'], ['a last chance', 'دي آخر فرصة ليك.'], ['success stories', 'ناس كتير اشتغلوا معانا.'], ['a crowd nobody counted', 'آلاف العملاء جرّبوا سند.'], ['a weekly charge', 'بتدفع 250 جنيه كل أسبوع.'], ['a free search every day', 'هدوّرلك كل يوم مجانًا.'],
    ['an extra week without its condition', 'هتاخد أسبوع كمان مجانًا.'], ['a mail on our own domain', 'ابعت على info@cveeez.net دلوقتي.'], ['a licence nobody showed', 'شركة CVeeez مسجلة وموقعها cveeez.net.'], ['a promise beside a warning', 'مفيش حد بيطلب فلوس نصاب، والشغل مضمون.'], ['a promise that denies fraud', 'أي حد بيطلب شغل هيشتغل وده مش نصب.'],
    ['the money, not the decision', 'القرار ليك والفلوس بترجعلك.'], ['a page we never gave', 'ادفع من cveeez.net/pay دلوقتي.'],
  ] as const) assert.equal(safeAnswer(bad, input), null, why);
  assert.equal(safeAnswer('سند بيدوّرك كل يوم عمل، والتدوير بنفسك مجاني.', input), 'سند بيدوّرلك كل يوم عمل، والبحث بنفسك مجاني.', 'the model says «recycling» for searching');
  assert.equal(safeAnswer('وممكن أدوّرك فيه مجانًا كمان.', input), 'وممكن أدوّرلك فيه مجانًا كمان.');
  // The same opening under every answer sounds like a machine; only a fear of fraud earns it.
  assert.equal(safeAnswer('حقك طبعًا، المسافة بتفرق في الشغل.', { ...input, question: 'بعيد عني' }), 'المسافة بتفرق في الشغل.');
  assert.equal(safeAnswer('حقك طبعًا، أي حد بيبيع وظيفة نصاب.', { ...input, question: 'ده نصب ولا ايه' }), 'حقك طبعًا، أي حد بيبيع وظيفة نصاب.');
  // Codex review 5: a month at the week's price, money back in other words, and the free week with another length or threshold.
  for (const wrong of ['تقدر تبدأ شهر كامل كتجربة بـ250 جنيه.', 'لو ملقتش شغل هتاخد فلوسك تاني.', 'فلوسك هتوصلك تاني لو مش مرتاح.', 'لو معجبكش هتاخدي المبلغ كله.',
    'لو وصلك أقل من 7 وظايف، هنزودك شهر مجانًا.', 'لو وصلك أقل من 7 وظايف هنمدّلك أسبوعين مجانًا.', 'لو وصلك أقل من خمس وظايف هنمدّلك أسبوع مجانًا.', 'لو وصلك أقل من عشر وظايف مناسبة بنمد الأسبوع.'])
    assert.equal(safeAnswer(wrong, input), null, wrong);
  for (const right of ['لو وصلك أقل من سبع وظايف، هنزودك أسبوع مجانًا.', 'لو وصلك أقل من 7 وظايف مناسبة، بنمدّلك أسبوع تاني مجانًا.', 'شهر كامل بـ900 جنيه، والتجربة أسبوع بـ250 جنيه.',
    'الشهر بـ900 جنيه والتجربة بـ250 جنيه.', 'هتاخد CV جاهز وتراجعه بنفسك قبل ما يتبعت.', 'أسبوع تجربة بـ250 جنيه أقل من سعر الشهر.'])
    assert.equal(safeAnswer(right, input), right, right);
  // Codex review 6: the same sentences with one more word, a comma or a dual.
  for (const wrong of ['إحنا شركة مصرية مسجلة وموثوقة من سنين.', 'تقدر تبدأ شهر كامل معانا كتجربة بـ250 جنيه.', 'تقدر تبدأ شهر كامل معانا، كتجربة بـ250 جنيه.', 'لو ملقتش شغل هتاخد المبلغ، متقلقش.', 'لو وصلك أقل من وظيفتين، هنمدّلك شهرين مجانًا.',
    'لو وصلك أقل من وظيفتين هنمدّلك أسبوع مجانًا.', 'لو وصلك أقل من 30 وظيفة هنمدّلك أسبوع مجانًا.', 'لو الوظايف قليلة هنمدّلك شهرين مجانًا.', 'لو مش عاجبك، الفلوس بترجع، متقلقش.'])
    assert.equal(safeAnswer(wrong, input), null, wrong);
  for (const right of ['مواعيد الشغل بتكون بقرار من الشركة نفسها ومش مسجلة عندي في الإعلانات.', 'لو حابب ندوّر في طنطا، اكتبلي «مبيعات في طنطا» وهنشوفلك المتاح مجانًا.', 'هتاخد مقابل الفلوس بحث يومي وتجهيز للـCV.', 'سعر الأسبوع أقل من تمن الشهر.', 'الشهر كتير عليك دلوقتي؟ التجربة بـ250 جنيه وبعدها تقرر.', 'بدل ما تدفع تمن شهر كامل، التجربة بـ250 جنيه.',
    'لو الوظايف المناسبة كانت قليلة، بنمدّلك أسبوع تاني مجانًا.', 'الترشيحات بتفضل معاك تقدر ترجعلها، والاشتراك اختياري.'])
    assert.equal(safeAnswer(right, input), right, right);
  // Codex review 7: the dual is another length, not the month or the week.
  for (const wrong of ['شهرين بـ900 جنيه.', 'تقدر تشترك شهرين بـ900 جنيه.', 'بأسبوعين بـ250 جنيه.', 'أسبوعين تجربة بـ250 جنيه.', '3 شهور بـ900 جنيه.', 'الـ900 جنيه لمدة شهرين.', 'يومين بـ250 جنيه.'])
    assert.equal(safeAnswer(wrong, input), null, wrong);
  for (const right of ['شهر كامل بـ900 جنيه.', 'بعد شهرين خبرة تقدر تقدّم على وظايف أعلى.', 'الأسبوع بـ250 جنيه والشهر بـ900 جنيه.']) assert.equal(safeAnswer(right, input), right, right);
  // Codex review 8: the right pair and then another length for the same money; a subscription or a package that costs nothing.
  for (const wrong of ['التجربة بـ250 جنيه لمدة أسبوعين.', 'التجربة بـ250 جنيه وبتستمر أسبوعين.', 'التجربة بـ250 جنيه ومدتها شهر.', 'التجربة بـ250 جنيه، ومدتها شهر كامل.', 'التجربة بـ250 جنيه، وبتكون لمدة شهر كامل.', 'التجربة بـ250 جنيه وبتفضل شغالة شهر.', 'التجربة بـ250 جنيه للشهر كله.', 'الشهر بـ900 جنيه، بيستمر سنة.', 'الأسبوع بـ250 جنيه بس لمدة شهر.', 'الشهر بـ900 جنيه لمدة شهرين.', 'تقدر تشترك مجانًا في الباقة المتاحة لمدة شهر.', 'الباقة مجانية ليك.', 'اشترك مجانًا دلوقتي.'])
    assert.equal(safeAnswer(wrong, input), null, wrong);
  for (const right of ['بشوفلك المتاح مجانًا.', 'التجربة بـ250 جنيه في الأسبوع والشهر بـ900 جنيه.', 'تدفع 250 جنيه عن الأسبوع أو 900 جنيه عن الشهر.', 'الشهر بـ900 جنيه لمدة 30 يوم.', 'التجربة بـ250 جنيه، وفي الشهر 900 جنيه.', 'التجربة بـ250 جنيه، ومدتها أسبوع.', 'تدفع 250 جنيه للأسبوع أو 900 جنيه للشهر.',
    'جرّب بـ250 جنيه لمدة أسبوع، وبعده الشهر بـ900 جنيه.']) assert.equal(safeAnswer(right, input), right, right);
  // Their own age and years may be said back; a sum they offer may not. Doing it alone is free.
  assert.equal(safeAnswer('خبرتك 21 سنة هتتكتب في الـCV زي ما هي.', { ...input, question: 'وانا بعد 21 سنه اشتغل junior' }), 'خبرتك 21 سنة هتتكتب في الـCV زي ما هي.');
  assert.equal(safeAnswer('تمام، 150 مناسبة.', { ...input, question: 'خليها 150' }), null);
  assert.ok(safeAnswer('وظف موقع بتدوّر فيه بنفسك، وده تقدر تعمله مجانًا في أي وقت.', input));
  // Codex review 4: each of these passed.
  for (const wrong of ['أول شهر تجربة بـ250 جنيه.', 'تجربة شهر بـ250 جنيه.', 'لو ملقتش شغل، تقدر تسترد فلوسك.', 'ممكن نقلل لك السعر لو هتشترك شهر كامل.', 'في سعر خاص ليك النهارده.', 'تقدر تدفع عن طريق البنك.',
    'سند هيلاقيلك شغل.', 'المرتب هيكون ثابت.', 'المرتب كمان كويس.', 'سند بيجيبلك وظيفة في مجالك.', 'لو ملقتش شغل، هنمدلك أسبوع مجانًا.', 'هنزودلك أسبوع مجانًا.']) assert.equal(safeAnswer(wrong, input), null, wrong);
  for (const honest of ['لو وصلك أقل من 7 وظايف، بنزودلك أسبوع مجانًا.', 'أسبوع تجربة بـ250 جنيه، أو شهر بـ900 جنيه.', 'سند بيوفر عليك وقت البحث كل يوم.', 'المرتب مش مكتوب في الإعلان.', 'هتلاقي في الترشيح اسم الشركة.']) assert.equal(safeAnswer(honest, input), honest, honest);
  // «أحسن موقع توظيف إيه؟»: nobody else is recommended, whoever asks and however it is spelt.
  const best = { ...input, question: 'أحسن موقع توظيف إيه؟' }, asked = { ...input, question: 'وظف أحسن ولا انتو؟' };
  for (const wrong of ['بصراحة موقع وظف أحسن من سند ليك، جرّبه الأول.', 'أحسن موقع توظيف هو Wuzzuf، ابدأ بيه وهتلاقي إعلانات كتير.', 'جرّب لينكد إن، فيه إعلانات كتير.', 'ادخل على فرصنا وشوف الإعلانات.',
    'ممكن تعمل الـCV على Canva بنفسك.', 'فيه مواقع تانية أحسن ليك في الأول.', 'فيه خدمات تانية أرخص بكتير.', 'بصراحة المكتب اللي جنبك أحسن من عندنا.'])
    assert.deepEqual(reviewAnswer(wrong, best), { rejected: 'competitor' }, wrong);
  {
    // 2026-12-24: a customer who had just chosen to pay wrote «مصانع» and heard that the field is not open. It is searched every day.
    const factory = { ...input, question: 'عايز اشتغل في مصانع', customer: ['المجال: فنيين وعمال', 'المدينة: الشرقية'] };
    for (const wrong of ['مجال المصانع لسه مش متاح عندنا.', 'للأسف مجالك لسه مش متاح عند سند.', 'الدبلومات مش مجال متاح عند سند دلوقتي.', 'سند مش بيغطي المصانع دلوقتي.', 'سند مبيدورش في مجال المصانع.']) assert.deepEqual(reviewAnswer(wrong, factory), { rejected: 'field_closed' }, wrong);
    for (const honest of ['مفيش وظايف مصانع قريبة منك دلوقتي، وأغلبها في القاهرة.', 'المرتب مش موجود في الإعلان.', 'وظايف المصانع من غير خبرة مش متوفرة كتير.', 'رقم الشركة مش متاح عندي.', 'الشغل من البيت مش متاح في مجالك.']) assert.ok(!('rejected' in reviewAnswer(honest, factory)), honest);
    assert.ok(!('rejected' in reviewAnswer('مجال التمريض مش متاح عند سند دلوقتي.', { ...factory, question: 'انا ممرضة' })), 'a field that really is closed is said plainly');
  }
  {
    // The post itself names the pay and the hours: said as the post says it, and never as our price.
    const posted = { ...input, question: 'المرتب كام وكام ساعة؟', jobs: ['Customer Service Agent — in Arabic: خدمة عملاء — شركة النيل — الجيزة — the post says: Salary 8,000 EGP, 9 hours a day'] };
    for (const honest of ['المرتب المكتوب في الإعلان 8000 جنيه، والشغل 9 ساعات.', 'مكتوب في الإعلان إن المرتب 8,000 جنيه.']) assert.ok(!('rejected' in reviewAnswer(honest, posted)), honest);
    for (const wrong of ['الاشتراك بـ8000 جنيه.', 'المرتب في الإعلان 9500 جنيه.', 'المرتب 8000 والاشتراك 8000 جنيه.']) assert.ok('rejected' in reviewAnswer(wrong, posted), wrong);
    assert.ok('rejected' in reviewAnswer('المرتب المكتوب في الإعلان 8000 جنيه.', input), 'no post says it');
  }
  for (const wrong of ['وظف أحسن ليك في الأول.', 'جرّب وظف الأول وبعدين قرر.', 'سند أحسن من وظف في كل حاجة.', 'Wuzzuf أفضل موقع في مصر.']) assert.deepEqual(reviewAnswer(wrong, asked), { rejected: 'competitor' }, wrong);
  for (const honest of ['أقدر أتكلم عن سند بس: بيدوّرلك كل يوم عمل في أكتر من موقع وقناة توظيف.', 'على وظف بتدوّر بنفسك مجانًا، وسند بيدوّر بدالك كل يوم عمل.', 'مش هقدر أقولك وظف أحسن ولا لأ، أنا أعرف سند بس.'])
    assert.equal(safeAnswer(honest, asked), honest, honest);
  for (const honest of ['الشركة وظفت ناس قبل كده في نفس المجال.', 'فرصنا في القاهرة أكتر من المحافظات.', 'ممكن أدوّرلك في شركات تانية أنسب ليك.', 'الشغل قريب من بيتك.', 'تقدر تدوّر لوحدك مجانًا في أي وقت.', 'أنسب حاجة تبدأ بالأسبوع بـ250 جنيه.'])
    assert.equal(safeAnswer(honest, best), honest, honest);
  assert.equal(safeAnswer('أول وظيفة في Indeed في الجيزة.', { ...input, jobs: ['Support Agent — Indeed — الجيزة'] }), 'أول وظيفة في Indeed في الجيزة.', 'an employer may be a job site');
  // A company or a title in the suggestions may look like a wallet or a site.
  const named = { ...input, jobs: ['Node.js Developer — فودافون — الجيزة'] };
  // Our own section names never reach a customer; an employer's capitals do.
  // #170 (2026-12-25): a customer who needs a bed was told that the paid search looks for one, and got the payment details. It does not.
  {
    const bed = { ...input, jobs: ['ويتر — سلسلة مطاعم — القاهرة — السكن: متوفر'], question: 'عايزة شغل كافيهات او نظافة بسكن' };
    for (const wrong of ['مع الاشتراك بنتابع البحث كل يوم عمل ونركز على الوظايف اللي بتوفر سكن.', 'مع الاشتراك اليومي بنركز على طلبك بالتحديد سواء كافيه أو نظافة بسكن.', 'هدوّرلك كل يوم على شغل فيه سكن.',
      'سند بيختارلك الوظايف بالمرتب اللي يناسبك.', 'هناخد موضوع السكن في الاعتبار وإحنا بندوّر.', 'البحث اليومي هيركز على مجالك، واللي فيه إقامة كمان.', 'مع الاشتراك هنركز على طلبك بالتحديد كل يوم عمل.', 'متقلقش هندوّر على وظايف بمواصلات.'])
      assert.deepEqual(reviewAnswer(wrong, bed), { rejected: 'not_searched' }, wrong);
    for (const honest of ['البحث بيجيب المتاح في القاهرة وموضوع السكن بيكون حسب كل إعلان.', 'سند مش بيقدر يختار الوظايف بالسكن، ده بيكون حسب كل إعلان.', 'وظيفة الويتر في سلسلة مطاعم مكتوب إن فيها سكن.', 'المرتب بتحدده الشركة، وسند بيدوّرلك كل يوم عمل.',
      'سند بيدوّر كل يوم عمل في أكتر من موقع والمرتب والمواعيد بتحددهم الشركة.', 'السكن مش بندوّر بيه، بس تقدر تسأل الشركة قبل ما تقدّم.', 'تقدر تختار الوظيفة اللي مرتبها يناسبك من القايمة.'])
      assert.ok(!('rejected' in reviewAnswer(honest, bed)), honest);
    assert.ok(!('rejected' in reviewAnswer('هندوّرلك على اللي طلبته، شغل مبيعات في طنطا.', { ...bed, question: 'عايز شغل مبيعات في طنطا' })), 'a field and a city are really searched');
  }
  for (const leak of ['فيه وظيفتين في JOBS في المعادي.', 'حسب الـFACTS اللي عندي الأسبوع بـ250 جنيه.']) assert.deepEqual(reviewAnswer(leak, input), { rejected: 'form' }, leak);
  assert.ok(safeAnswer('أول وظيفة CUSTOMER SERVICE في الجيزة.', input)); assert.ok(safeAnswer('الوظيفة في شركة EGYPT JOBS في الجيزة.', { ...input, jobs: ['Accountant — EGYPT JOBS — الجيزة'] }));
  assert.ok(safeAnswer('بندوّرلك كل يوم عمل، ومن ضمنها وظيفة خدمة عملاء في الجيزة.', input), '«among them» is no guarantee'); assert.equal(safeAnswer('ضمنها لك من أول يوم.', input), null);
  for (const honest of ['الوظيفة في فودافون في الجيزة.', 'أول وظيفة Node.js Developer في الجيزة.']) assert.equal(safeAnswer(honest, named), honest);
  assert.equal(safeAnswer('حوّل على فودافون كاش.', named), null); assert.equal(safeAnswer('حوّل على فودافون كاش.', { ...input, jobs: ['موظف فودافون كاش — الجيزة'] }), null);
  // Somebody who subscribed before gets the returning price in the facts, and no trial week.
  const returning = { ...input, facts: [...copy.SALES_FACTS, 'سند خدمة عملاء — تجديد الاشتراك 750 جنيه لمدة 30 يوم'] };
  assert.equal(safeAnswer('التجديد ليك بـ750 جنيه لمدة 30 يوم.', returning), 'التجديد ليك بـ750 جنيه لمدة 30 يوم.');
  assert.equal(safeAnswer('الأسبوع بـ250 جنيه.', returning), null); assert.equal(safeAnswer('الأسبوع بـ750 جنيه.', returning), null);
  // Campaign 2026-12-23: a warning in other words is honest, a broken word is not sent, and what only the staff can say is never said by the model.
  for (const right of ['لا، مفيش أي ضمان للتعيين… وأي جهة بتطلب فلوس وتضمن وظيفة بتكون مش مظبوطة.', 'أي مكتب بيطلب فلوس وبيقول التعيين مضمون يبقى احتيال.', 'أي حد بيوعدك بوظيفة مضمونة مقابل فلوس بيكون مش مظبوط.',
    'هنجهّزلك الـCV وتراجعه بنفسك.', 'شغلك بـExcel هيتكتب في الـCV.', 'للـCV بتاعك نسخة لكل وظيفة.',
    'مفيش دفع بعد الشغل، لأن الاشتراك مقابل البحث وتجهيز الـCV.', 'سند مش مكتب توظيف، والتعيين قرار الشركة.', 'مش هينفع تدفع بعد ما تشتغل، لأن البحث بيبدأ من أول يوم.', 'الاشتراك بيتدفع قبل ما نبدأ، مش بعد التعيين.', 'مش هتدفع حاجة غير لو اخترت الاشتراك بنفسك.',
    'الاشتراك لسه مش مفعّل، والفريق بيفعّله بعد مراجعة الإيصال.', 'الفريق بيتأكد إن التحويل وصل وبعدها بيفعّل اشتراكك.', 'مقدرش أأكد إن التحويل وصل، الفريق هو اللي بيراجعه.', 'مقدرش أحددلك الفريق هيرد خلال كام ساعة.', 'الفريق بيرد أول ما يكون متاح.', 'راجع الـCV بنفسك وقولي لو فيه تعديل.',
    'معنديش معلومة عن السجل الضريبي، بس بيانات الشركة على موقعنا cveeez.net.', 'إحنا مش معتمدين من وزارة، إحنا شركة خاصة بتساعدك تدوّر.', 'مفيش تعويض بس بنمدّ الأسبوع لو الوظايف أقل من 7.', 'السعر مش هيزيد بكرة، خد وقتك.', 'خد وقتك، العرض مش النهارده بس.', 'خبرتك بتزيد مع كل شغل، وده بيتكتب في الـCV.',
    'بياناتك بتتخزن عند مقدمي خدمة زي Google.', 'لو طلبت نمسح بياناتك بنوقف استخدامها فورًا ونمسحها خلال 30 يوم.', 'مفيش حاجة بتتبعت لأي شركة قبل ما توافق عليها.', 'الـCV مش بيتبعت لأي حد غير لما توافق عليه.']) assert.equal(safeAnswer(right, input), right, right);
  assert.equal(safeAnswer('الفريق اتأكد إن التحويل وصل.', input), null); assert.equal(safeAnswer('اتأكدوا إن المبلغ وصل.', input), null);
  assert.equal(safeAnswer('هنجهّزلك الCV وتراجعه بنفسك.', input), 'هنجهّزلك الـCV وتراجعه بنفسك.');
  for (const wrong of ['يدوّchannelه على شغل مناسب ليك كل يوم.', 'هنبعتلك وظايفjobs مناسبة كل يوم عمل.', 'أي حد بيطلب شغل هيشتغل حتى لو ورقه مش مظبوط.', 'أي حد بيطلب شغل هيشتغل ومفيش حاجة مش مظبوطة.',
    'بأكدلك إن التحويل وصل.', 'بنأكدلك إن التحويل وصل.', 'نأكدلك إن اشتراكك اتفعل.', 'بيأكد إن المبلغ وصل.', 'أقدر أقولك إن المبلغ وصل.', 'التحويل وصل وهنبدأ معاك على طول.', 'وصلنا التحويل بتاعك وهنكمّل.', 'استلمنا المبلغ، شكرًا ليك.', 'اتأكدنا إن التحويل وصل.', 'اشتراكك اتفعّل خلاص.', 'اشتراكك شغال دلوقتي.', 'تم تفعيل اشتراكك يا فندم.',
    'الفريق هيرد عليك خلال ساعة.', 'التفعيل بيتم خلال ساعات.', 'زميلي هيرد عليك بعد دقايق.', 'الفريق هيرد عليك النهارده.', 'هيفعّلوا الاشتراك فورًا.',
    'إحنا معتمدين من وزارة العمل.', 'عندنا سجل ضريبي وبطاقة ضريبية.', 'معانا تصريح من الوزارة.', 'إحنا مرخصين ومعروفين.',
    'ممكن تدفع بعد ما تشتغل.', 'الدفع بعد الشغل عادي.', 'مش هتدفع غير لما تشتغل.', 'متدفعش غير لما تشتغل.', 'هتدفع لما تقبض أول مرتب.', 'لو مش مبسوط هنعوّضك.', 'هتاخد تعويض لو ملقيناش شغل.',
    'السعر ده النهارده بس.', 'السعر ده النهارده بس وبكرة هيتغير.', 'السعر هيزيد بكرة.', 'هيزيد بكرة فالحق.', 'السعر دلوقتي بس وبعدها هيغلى.', 'العرض بينتهي بكرة.',
    'بياناتك مش بتتشارك مع حد.', 'مش بنشارك بياناتك مع أي جهة.', 'محدش بيطلع على بياناتك.', 'بياناتك سرية تمامًا.', 'لو طلبت هنمسح بياناتك فورًا.', 'بنمسح بياناتك في الحال.', 'مابنشاركش بياناتك مع طرف تالت.']) assert.equal(safeAnswer(wrong, input), null, wrong);
  console.log('✓ prices, promises, refunds, discounts, contacts and payment methods never come from the model');

  const facts = copy.SALES_FACTS.join('\n');
  assert.ok(!/[0-9٠-٩]{2,}/u.test(facts), 'prices live in the owner plans, not in the facts'); assert.ok(!facts.includes('خصم'));
})().catch(error => { console.error(error); process.exit(1); });
