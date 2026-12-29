/**
 * The guided conversation (#171): the texts the owner approved on 2026-12-25, played from the first message to the approved CV,
 * and what happens when the customer leaves the path. Invented people, jobs and accounts only.
 */
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { chat, job, METHODS, TERMS, type ChatConfig } from './sanad-guided-chat';
import { cairoAt } from '../sanad/alloc/config';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import { chatStyle } from '../sanad/funnel/store';
import * as copy from '../sanad/funnel/copy';
import { sharesWithEmployers, type FunnelState, type JobSuggestion } from '../sanad/funnel/types';
import { consentNoticeVersion } from '../sanad/funnel/question-dispatch';
import { talentRow } from '../sanad/talent/pool';
import { talentCard } from '../sanad/talent/row';
import * as say from '../sanad/funnel/guided-copy';
import * as hear from '../sanad/funnel/guided-hear';
import { cvTextAr } from '../sanad/funnel/guided';

const has = (text: string, ...parts: string[]): void => { for (const part of parts) assert.ok(text.includes(part), `«${part}» in:\n${text}`); };
const lacks = (text: string, ...parts: string[]): void => { for (const part of parts) assert.ok(!text.includes(part), `no «${part}» in:\n${text}`); };
const HELLO = 'مساء الخير 👋\nأنا سند، مساعد ذكاء اصطناعي من CVeeez. بدوّرلك على شغل في مصر، وهبعتلك دلوقتي لحد 3 وظايف مجانًا.';
/** To the offer, a woman who said so. */
async function toOffer(config: ChatConfig = {}, first = 'انا بنت عايزة شغل نظافة، من غير خبرة، القاهرة') {
  const c = chat(config);
  await c.say(first); await c.say('1'); const offer = await c.say('1');
  return { c, offer };
}
async function toQuestions(config: ChatConfig = {}) { const { c } = await toOffer(config); await c.say('نبدأ'); return { c, first: await c.say('1') }; }

async function approvedTexts() {
  const c = chat();
  assert.equal(await c.say('السلام عليكم'), `${HELLO}\n\nاكتبلي 3 حاجات في رسالة واحدة:\n• بتشتغل إيه؟\n• خبرتك كام سنة؟\n• ساكن في أنهي محافظة؟\n\nمثال: خدمة عملاء، 3 سنين، القاهرة`);
  has(await chat({}, cairoAt('2026-12-27', '09:00')).say('السلام عليكم'), 'صباح الخير 👋');
  const w = chat({ jobs: [[job(1, {}, { deadlineMs: cairoAt('2027-01-31', '12:00') }), job(2, {}, { ageAr: 'لحد 27 سنة' }), job(3, {}, { hoursAr: 'من 8:30 الصبح لـ5:30 العصر' })]] });
  assert.equal(await w.say('انا بنت وعايزة شغل تمريض في مستشفى من غير خبرة في القليوبية'), `${HELLO}\n\nفهمت: تمريض في مستشفى، من غير خبرة، في القليوبية.\n`
    + 'للأسف «تمريض في مستشفى» لسه مش عندي. تقدري تختاري واحدة من دول:\n\n'
    + '*الاختيار الأول : 1️⃣* تسجّلي مجانًا في شبكة مواهب CVeeez، ولو ملفك عجب شركة تطلب تتواصل معاكي\n'
    + '*الاختيار التاني : 2️⃣* نعملك سيرة ذاتية (CV) احترافية، وتقدّمي بيها بنفسك\n'
    + '*الاختيار التالت : 3️⃣* نعملك حساب LinkedIn احترافي\n'
    + '*الاختيار الرابع : 4️⃣* أدوّرلك على شغل في مجال تاني، زي النظافة أو الكاشير أو الاستقبال\n\nاكتبي رقم الاختيار.');
  await w.say('4');
  assert.equal(await w.say('نظافة في القاهرة'), 'تمام. هدوّرلك بالبيانات دي:\nالشغل: عامل نظافة\nالمكان: القاهرة\nالخبرة: من غير خبرة\n\nلو صح، اكتبي 1. لو فيها غلط، اكتبي الصح.');
  const jobs = await w.say('1');
  assert.equal(jobs, 'دي أقرب 3 وظايف ليكي:\n\n*الوظيفة الأولى : 1️⃣ عمال نظافة، سيتي مول*\nالمكان: القاهرة\nالمرتب: 7000 جنيه\nالمؤهل: متوسط\nآخر ميعاد للتقديم: 31 يناير\n\n'
    + '*الوظيفة التانية : 2️⃣ عامل نظافة مكاتب، شركة النور*\nالمكان: القاهرة\nالمرتب: مش مكتوب في الإعلان\nالسن: لحد 27 سنة\n\n'
    + '*الوظيفة التالتة : 3️⃣ مشرف نظافة*\nالمكان: القاهرة\nالمرتب: مش مكتوب في الإعلان\nالمواعيد: من 8:30 الصبح لـ5:30 العصر\n\n'
    + 'لو في وظيفة مناسبة ليكي، اكتبي رقمها.\nلو مفيش، اكتبي «ولا وظيفة».');
  assert.equal(await w.say('1'), 'اختيارك: عمال نظافة، سيتي مول، بـ7000 جنيه.\n\nعشان تقدّمي عليها، بعملك ملف في سند لمدة أسبوع بـ250 جنيه. هتاخدي فيه:\n'
    + '• CV احترافي من مؤهلك وخبرتك، وتراجعيه بنفسك\n• وظايف جديدة توصلك هنا 5 أيام في الأسبوع\n• CV مخصوص لكل وظيفة تختاريها، ومعاه طريقة التقديم\n\n'
    + 'لو وصلك أقل من 7 وظايف، بنزوّدلك أسبوع مجانًا.\nالـ250 بتدفعيها مرة واحدة لـCVeeez مقابل الـCV والبحث. قرار التعيين عند الشركة.\n\n'
    + 'عايزة تبدئي؟ اكتبي «نبدأ».\nعايزة مدة أطول؟ اكتبي «باقات».');
  assert.equal(await w.say('نبدأ'), 'تمام. محتاج بياناتك عشان أكتب الـCV، وأبعت ملفك ورقمك لشركات بتوظّف.\n\n'
    + 'هقراها بالذكاء الاصطناعي، وبتتخزّن على سيرفرات خارجية، وبنمسحها لو طلبتي. وملخص من غير اسمك ورقمك ممكن يظهر على موقعنا.\nتفاصيل الخصوصية: https://sanad.cveeez.net/privacy\n\nلو موافقة، اختاري الطريقة:\n'
    + '*الطريقة الأولى : 1️⃣* أسألك سؤال سؤال\n*الطريقة التانية : 2️⃣* أبعتلك كل الأسئلة مرة واحدة\n*الطريقة التالتة : 3️⃣* تبعتيلي CV قديم');
  assert.equal(w.state.consent, null, 'nothing is agreed before the number');
  const answers: [string, string][] = [['1', 'السؤال الأول: اسمك الثلاثي إيه؟'], ['منى علي حسن', 'السؤال التاني: سنّك كام؟'], ['26', 'السؤال التالت: ساكنة فين؟ اكتبي المنطقة والمحافظة.'],
    ['شبرا، القاهرة', 'السؤال الرابع: آخر شهادة معاكي إيه، وسنة كام؟\nمثال: دبلوم تجارة، 2019.'],
    ['دبلوم تجارة 2019', 'السؤال الخامس: اشتغلتي أو اتدرّبتي فين قبل كده، وكنتي شغالة إيه؟\nمثال: كاشير في سوبر ماركت.\nلو دي أول مرة، اكتبي «أول مرة».'],
    ['متدربة تمريض، مستشفى خاص في قليوب', 'قعدتي هناك قد إيه؟ مثال: شهرين، أو سنة ونص.'], ['شهر', 'كنتي بتعملي إيه هناك في اليوم العادي؟\nلو صعب تكتبيه، اكتبي «اكتبه إنت».'],
    ['اكتبه إنت', 'كتبتلك الوصف ده:\n*متدربة تمريض، مستشفى خاص في قليوب، شهر*\n• استقبال العملاء\n• ترتيب الأوراق\n• الرد على التليفون\n\nلو كله حصل، اكتبي 1. لو في حاجة معملتيهاش، اكتبيها وأشيلها.'],
    ['مردتش على التليفون', 'تمام، شلتها.\nاشتغلتي في مكان تاني؟ اكتبي اسمه وكنتي شغالة إيه، أو اكتبي «لأ».'],
    ['لأ', 'السؤال الأخير: نكتب في الـCV رقم الواتساب ده، ولا رقم تاني؟\nلو ده، اكتبي 1. لو رقم تاني، اكتبيه.'],
    ['1', 'بياناتك كملت ✅ فاضل الدفع.\nالمبلغ: 250 جنيه\nالطريقة: فودافون كاش أو إنستاباي\nالرقم: 01000000000\nالاسم اللي هيظهرلك: Test Name\n\nبعد التحويل، ابعتي صورة الإيصال هنا.']];
  for (const [said, next] of answers) assert.equal(await w.say(said), next, `after «${said}»`);
  const consent = w.state.consent!;
  assert.ok(consent, 'the number of a way is the consent');
  const source = w.state.cvSource!.map(part => part.text).join('\n');
  has(source, 'الاسم: منى علي حسن', 'السن: 26 سنة', 'السكن: شبرا، القاهرة', 'الموبايل: 01000000001', 'المؤهل: دبلوم تجارة 2019', '1. متدربة تمريض، مستشفى خاص في قليوب', 'المدة: شهر', '- استقبال العملاء');
  lacks(source, 'التليفون');
  await w.send('image');
  assert.equal(await w.activate(), 'وصل التحويل ✅ اشتراكك بدأ يا منى.\n\n• هبعتلك الـCV تراجعيه\n• بعد موافقتك عليه، أبعتلك طريقة التقديم على عمال نظافة، سيتي مول\n• أول قايمة وظايف هتوصلك بكرة الساعة 10 الصبح 📋');
  assert.equal(w.state.stage, 'cv_review');
  // The number is in the CV: no question about an e-mail stands between the payment and the file.
  const file = await w.tick(); has(file, '[CV.pdf]', 'راجعيه كويس'); lacks(file, 'الإيميل');
  const after = await w.say('1');
  has(after, 'طريقة التقديم على عمال نظافة، سيتي مول:', 'https://example.test/apply');
  lacks(await w.say('شكرا'), 'example.test');
  assert.equal(w.calls.filter(call => call.name === 'writeDuties').length, 1);
  console.log('✓ the approved texts, word for word, from the greeting to the way to apply');
}

async function beforeTheJobs() {
  const c = chat();
  has(await c.say('كاشير'), HELLO, 'فهمت: كاشير.', 'فاضل سؤالين:', 'خبرتك كام سنة؟', 'ساكن في أنهي محافظة؟');
  has(await c.say('سنة، الجيزة'), 'الشغل: كاشير', 'المكان: الجيزة', 'الخبرة: سنة');
  has(await c.say('لا المكان المنيا'), 'دي أقرب 3 وظايف ليك:');
  const [, query, , guide] = [null, ...c.calls.find(call => call.name === 'suggestJobs')!.args] as [null, { place: { governorate: string } }, unknown, { years: number }];
  assert.equal(query.place.governorate, 'minya'); assert.equal(guide.years, 1);
  const two = chat(); await two.say('السلام عليكم');
  has(await two.say('كاشير\n3 سنين\nالقاهرة'), 'الخبرة: 3 سنين');
  has(await chat().say('سواق خبرة 10 سنين اسكندرية'), 'رخصتك خاصة ولا مهنية؟ ولو مهنية، درجة كام؟');
  const driver = chat(); await driver.say('سواق خبرة 10 سنين اسكندرية');
  has(await driver.say('مهنية درجة تالتة'), 'الشغل: سائق', 'الرخصة: مهنية درجة تالتة'); await driver.say('1');
  assert.equal((driver.calls.at(-1)!.args[2] as { licence: string }).licence, 'third');
  const lost = chat(); await lost.say('السلام عليكم'); has(await lost.say('بببب'), 'معلش، مفهمتش الشغلانة');
  has(await lost.say('كاشير القاهرة سنتين'), 'تمام. هدوّرلك بالبيانات دي:');
  has(await lost.say('غلط'), 'إيه اللي غلط؟'); has(await lost.say('امن'), 'دي أقرب 3 وظايف ليك:');
  // A question, the price or a person first: answered, with our own question under it, and the customer counted once.
  for (const [said, part] of [['بكام', 'أسبوع بـ250 جنيه، أو شهر بـ900 جنيه.'], ['انتو نصابين؟', 'حقك تسأل'], ['عايز اكلم حد', 'وصّلت للفريق'], ['السلام عليكم', 'مساء الخير'], ['كاشير', 'فهمت: كاشير']] as const) {
    const one = chat(); has(await one.say(said), part, HELLO, 'خبرتك كام سنة؟');
    has(await one.say('كاشير القاهرة سنتين'), 'تمام. هدوّرلك بالبيانات دي:');
    assert.equal(one.events.filter(name => name === 'started').length, 1, `«${said}» counts one customer`);
  }
  for (const [n, part] of [['1', 'التسجيل مجاني'], ['2', 'سيرة ذاتية (CV)'], ['3', 'حساب LinkedIn']] as const) {
    const one = chat(); await one.say('عايز شغل تمريض'); has(await one.say(n), part);
    if (n !== '1') assert.equal(one.state.owner, 'human');
  }
  const order = chat(); assert.equal(await order.say('عايز اعمل حساب لينكدان'), 'تمام، طلبك حساب LinkedIn. بعتّ طلبك للفريق، وهيكلمك هنا بالسعر والتفاصيل.');
  console.log('✓ before the jobs: missing facts, corrections, a licence, closed work and first messages that are questions');
}

async function theJobs() {
  const c = chat(); await c.say('كاشير القاهرة سنتين');
  // «1» typed before the list arrived answers the message before it.
  await c.sayUndelivered('1'); assert.equal(await c.say('1'), ''); has(await c.say('1'), 'اختيارك:');
  const d = chat(); await d.say('كاشير القاهرة سنتين'); await d.say('1');
  has(await d.say('السن لحد كام؟'), 'مش مكتوب في الإعلان', 'لو في وظيفة مناسبة ليك'); has(await d.say('أتواصل مع الإعلانات دي إزاي؟'), 'التقديم بيكون من لينك أو رقم في الإعلان نفسه.');
  lacks(await d.say('هو أنا اللي هدفع؟'), 'الشركة بتدفع'); has(await d.say('ولا وظيفة'), 'إيه اللي مش مناسب؟'); has(await d.say('2'), 'عايز المرتب يبدأ من كام؟');
  has(await d.say('8000'), 'دي أقرب');
  const guide = d.calls.at(-1)!.args[2] as { minSalary: number; exclude: string[] };
  assert.equal(guide.minSalary, 8000); assert.deepEqual(guide.exclude, ['v1', 'v2', 'v3'], 'the jobs they turned down stay away');
  has(await d.say('شركة النور'), 'اختيارك: عامل نظافة مكاتب، شركة النور.');
  has(await d.say('3'), 'اختيارك: مشرف نظافة.');
  const far = chat({ jobs: [[job(1, { elsewhere: true } as never)], [job(2)]] }); await far.say('خياطة، سنتين، القاهرة');
  has(await far.say('1'), 'مفيش دلوقتي إعلان', 'في القاهرة. أقرب وظيفة ليك في مكان تاني:', 'لو مناسبة ليك، اكتب 1.\nلو بعيدة، اكتب «بعيد».');
  // The city was named already, so it is not asked again: what is true there, and what they can do.
  has(await far.say('بعيد'), 'مفيش دلوقتي إعلان', 'في القاهرة، فمش هطلب من حضرتك اشتراك.', '«بلّغني»'); has(await far.say('الشرقية'), 'دي أقرب وظيفة ليك:', 'لو مش مناسبة، اكتب «لا».');
  // No job, no price; one look a day until one fits.
  const none = chat({ jobs: [[], [], [job(1)]] }); await none.say('كاشير، سنتين، اسوان');
  const nothing = await none.say('1'); has(nothing, 'مفيش دلوقتي إعلان كاشير في أسوان، فمش هطلب من حضرتك اشتراك.', '«بلّغني»'); lacks(nothing, '250');
  has(await none.say('بلغني'), 'هدوّر كل يوم لمدة أسبوعين');
  none.wait(17.5 * 3_600_000); assert.equal(await none.tick(), ''); none.wait(24 * 3_600_000); has(await none.tick(), 'لقيت اللي طلبت أبلّغك بيه', 'عمال نظافة، سيتي مول');
  none.wait(24 * 3_600_000); assert.equal(await none.tick(), '', 'told once'); has(await none.say('1'), 'اختيارك:');
  const down = chat({ jobs: [null] }); await down.say('كاشير، سنتين، اسوان'); has(await down.say('1'), 'مش قادر أفتح الوظايف دلوقتي'); has(await down.say('1'), 'دي أقرب');
  // Whoever stopped after the greeting hears from us once, the next day.
  const quiet = chat(); await quiet.say('السلام عليكم'); assert.equal(await quiet.tick(), ''); quiet.wait(17.5 * 3_600_000);
  assert.equal(await quiet.tick(), 'لسه بتدوّر على شغل؟ اكتبلي شغلك ومحافظتك بس.\nمثال: كاشير، الجيزة'); quiet.wait(86_400_000); assert.equal(await quiet.tick(), '');
  console.log('✓ the jobs: early numbers, questions about the ad, nothing suitable, far, none, the daily look and the one reminder');
}

/** A reply waits 15 to 80 seconds for its turn on the number, and people go on writing (the first real customer, 2026-12-25). */
async function beforeItArrived() {
  const facts = async () => { const c = chat(); await c.say('السلام عليكم'); await c.say('بوفيه'); await c.say('خبرة 10 سنين'); return c; };
  const c = await facts(); has(await c.sayUndelivered('القاهرة'), 'الشغل: عامل بوفيه وأوفيس بوي', 'الخبرة: 10 سنين');
  assert.equal(await c.sayUndelivered('القاهرة'), '', 'the data is on its way: the same words again are no yes to it');
  assert.equal(c.calls.filter(call => call.name === 'suggestJobs').length, 0);
  const more = await facts(); await more.sayUndelivered('القاهرة');
  has(await more.sayUndelivered('لا خليها الجيزة'), 'هدوّرلك بالبيانات دي', 'المكان: الجيزة'); assert.equal(more.calls.filter(call => call.name === 'suggestJobs').length, 0, 'the data again with what they changed, not a search');
  // The list: the same words, a number or «ولا وظيفة» wait for it; other words are another search, and the list they never saw may come back in it.
  for (const said of ['القاهرة', 'ولا وظيفة', 'الاولى', 'عمال نظافة']) {
    const list = chat({ jobs: [[job(1), job(2), job(3)]] }); await list.say('نظافة، سنتين، القاهرة'); has(await list.sayUndelivered('1'), 'دي أقرب'); assert.equal(await list.sayUndelivered(said), '', said);
    assert.equal(list.state.guided!.step, 'jobs');
  }
  const other = chat(); await other.say('نظافة، سنتين، القاهرة'); await other.sayUndelivered('1'); has(await other.say('كاشير في الجيزة'), 'دي أقرب');
  assert.deepEqual((other.calls.at(-1)!.args[2] as { exclude: string[] }).exclude, []);
  // «ولا وظيفة» twice: the second is no «نوع الشغل».
  const none = chat(); await none.say('نظافة، سنتين، القاهرة'); await none.say('1'); has(await none.sayUndelivered('ولا وظيفة'), 'إيه اللي مش مناسب؟'); assert.equal(await none.say('ولا وظيفة'), '');
  const seen = chat(); await seen.say('نظافة، سنتين، القاهرة'); await seen.say('1'); await seen.say('ولا وظيفة'); has(await seen.say('ولا وظيفة'), '1 للمكان'); has(await seen.say('عايز شغل تاني'), 'أدوّرلك على شغل إيه؟');
  // The job they chose, said twice, does not skip the price.
  const twice = chat(); await twice.say('نظافة، سنتين، القاهرة'); await twice.say('1'); has(await twice.sayUndelivered('الوظيفة الأولى'), '250 جنيه'); assert.equal(await twice.say('الوظيفة الأولى'), ''); assert.equal(twice.state.guided!.step, 'offer');
  // The words of our own lists are the number.
  for (const said of ['الاختيار الأول', 'رقم الاختيار 1', '1️⃣', 'الاختيار الأول : 1️⃣']) { const closed = chat(); await closed.say('عايز شغل تمريض'); has(await closed.say(said), 'التسجيل مجاني'); }
  const link = chat(); await link.say('عايز شغل تمريض'); await link.sayUndelivered('1'); assert.equal(await link.say('رقم الاختيار 1'), '', 'the link is on its way');
  const { c: way } = await toOffer(); await way.say('نبدأ'); has(await way.say('الطريقة التانية'), 'اسمك الثلاثي'); assert.equal(way.state.guided!.method, 2);
  // One job turned down inside the field they want, and the desk of a clinic.
  const cleaner = chat(); await cleaner.say('السلام عليكم'); has(await cleaner.say('بوفيه بس مش نظافه'), 'فهمت: عامل بوفيه وأوفيس بوي'); assert.deepEqual(cleaner.state.avoid?.roleIds, ['srv_cleaner']);
  const clinic = await facts(); await clinic.say('القاهرة'); await clinic.say('1'); await clinic.say('ولا وظيفة'); await clinic.say('3');
  const desk = await clinic.say('ممكن مع دكتور في عيادة'); has(desk, 'دي أقرب'); lacks(desk, 'مش عندي');
  assert.equal((clinic.calls.at(-1)!.args[0] as { field: { roleId: string } }).field.roleId, 'adm_reception');
  // Work Sanad does not search, named after one it does: the first is not called closed.
  const nurse = await facts(); await nurse.say('القاهرة'); await nurse.say('1'); const no = await nurse.say('عايز شغل تمريض'); has(no, '«تمريض» لسه مش عندي'); lacks(no, 'بوفيه');
  assert.ok((await chat().say('ربة منزل بدور على شغل اونلاين')).includes('اكتبي'));
  assert.ok(say.searchStep(desk) && say.searchStep(no)); assert.ok(!say.searchStep(HELLO) && !say.searchStep(say.talentAr(false)));
  // «اكتر من 20 سنة» is work, not an age; an age the years of work make impossible is dropped.
  const tailor = chat(); await tailor.say('السلام عليكم'); has(await tailor.say('في الملابس ترزي\nاكثر من  20 سنة\nمحافظة الجيزة'), 'هدوّرلك بالبيانات دي', 'الخبرة: 20 سنة'); assert.equal(tailor.state.guided!.age, undefined);
  const mixed = chat(); await mixed.say('السلام عليكم'); await mixed.say('كاشير، 20 سنة، الجيزة'); has(await mixed.say('خبرة 20 سنة'), 'الخبرة: 20 سنة'); assert.equal(mixed.state.guided!.age, undefined);
  // Three photos of one CV get one line.
  const photos = chat(); await photos.say('السلام عليكم'); has(await photos.send('image'), 'وصلني الملف'); assert.equal(await photos.send('image'), ''); assert.equal(await photos.send('image'), ''); assert.equal(photos.state.cvParts.length, 3);
  console.log('✓ what they write before our reply reached them');
}

/** What the first evening's customers wrote (2026-12-25), in other people's words. */
async function theFirstEvening() {
  const away = (n: number) => job(n, { elsewhere: true, placeAr: 'القاهرة' } as Partial<JobSuggestion>), far = [away(1), away(2), away(3)];
  const toFar = async (more: (JobSuggestion[] | null)[] = []) => { const c = chat({ jobs: [far, ...more] }); await c.say('سكرتارية، سنتين، الغربية'); has(await c.say('1'), 'في مكان تاني'); return c; };
  // Their own place, and no other: said once, never asked for again.
  for (const said of ['انا من الغربيه ما ينفعشي القاهره', 'في محافظتي طبعا', 'القاهرة بعيدة عليا', 'بعيد']) {
    const c = await toFar([far]), answer = await c.say(said); has(answer, 'مفيش دلوقتي إعلان', 'في الغربية', '«بلّغني»'); lacks(answer, 'أنهي محافظة', 'مكان تاني');
    assert.equal(c.state.guided!.step, 'none', said);
  }
  const why = await toFar(); await why.say('ولا وظيفة'); has(await why.say('المكان'), 'في الغربية', '«بلّغني»');
  // «مش هقدر أدفع» is about the money, wherever the job is.
  const money = await toFar(); await money.say('1'); lacks(await money.say('مش هقدر ادفع دلوقتي'), 'مفيش دلوقتي إعلان'); assert.equal(money.state.guided!.near, undefined);
  has(await money.say('القاهرة بعيدة'), 'مفيش دلوقتي إعلان', 'في الغربية', '«بلّغني»');
  for (const said of ['مش هقدر ادفع', 'مش هينفع دلوقتي', 'ما ينفعش أدفع بعد الشغل؟']) assert.equal(hear.saidPlace(said).refused, false, said);
  for (const said of ['مش هقدر اروح القاهرة', 'مش هينفع في كفر الشيخ', 'ما ينفعشي القاهره خالص', '6 اكتوبر بعيدة', 'كفر الشيخ بعيدة عليا']) assert.deepEqual(hear.saidPlace(said), { place: null, refused: true }, said);
  // The daily look keeps to it too; another governorate of theirs opens the search again.
  const later = await toFar([far, far]); await later.say('بعيد'); await later.say('بلغني'); later.wait(24 * 3_600_000); assert.equal(await later.tick(), '', 'a job in the place they refused is no news');
  has(await later.say('طب شوف في الجيزة'), 'في الجيزة'); assert.equal(later.state.guided!.near, undefined);
  // Any work in their own city, after a list from another one.
  const any = await toFar([[job(1)]]); has(await any.say('مفيش اي شغل في الغربية'), 'دي أقرب وظيفة ليك');
  // Where they live, not where they worked.
  const zayed = chat(); await zayed.say('السلام عليكم'); await zayed.say('كنت شغال امن قبل كده في الشيخ زايد... من الدقهليه'); assert.equal(zayed.state.jobSearch!.place!.governorate, 'dakahlia');
  assert.equal(hear.saidPlace('انا من المنيا وعايز شغل في القاهرة').place!.governorate, 'cairo'); assert.equal(hear.saidPlace('كنت شغال في القاهرة').place!.governorate, 'cairo');
  assert.deepEqual(hear.saidPlace('ما ينفعش القاهرة'), { place: null, refused: true }); assert.equal(hear.saidPlace('القاهرة').refused, false);
  // A woman who only says what she did is not shown a job for men.
  const worked = chat(); await worked.say('السلام عليكم'); await worked.say('كنت شغاله في محل ملابس'); assert.equal(worked.state.heardGender, 'female');
  // «من غير» after the data was shown is about the years.
  const none = chat(); await none.say('السلام عليكم'); await none.say('امن'); await none.say('اسكندرية'); await none.say('من غير'); assert.equal(none.state.guided!.years, 0);
  const idle = chat(); await idle.say('السلام عليكم'); has(await idle.say('مش بشتغل\nمعنديش\nأسوان'), 'تحب أدوّرلك على شغل إيه؟');
  // The pay, the way people say it.
  for (const [said, pay] of [['10', 10_000], ['من عشرة انا عندي اولاد', 10_000], ['8 الاف', 8000], ['6000', 6000], ['عندي 3 اولاد', null], ['1', null]] as const) assert.equal(hear.saidSalary(said, true), pay, said);
  assert.equal(hear.saidSalary('10'), null, 'not asked');
  const pay = chat(); await pay.say('امن، سنتين، اسكندرية'); await pay.say('1'); await pay.say('ولا وظيفة'); await pay.say('2'); has(await pay.say('من عشرة'), 'دي أقرب'); assert.equal((pay.calls.at(-1)!.args[2] as { minSalary: number }).minSalary, 10_000);
  // Weak English under the list: the next one is Arabic only.
  const arabic = chat(); await arabic.say('كول سنتر، سنتين، القاهرة'); await arabic.say('1'); has(await arabic.say('بس أنا ضعيف في اللغة الإنجليزية'), 'دي أقرب'); assert.equal((arabic.calls.at(-1)!.args[0] as { arabicOnly?: boolean }).arabicOnly, true);
  // The work they want instead, in words Sanad does not know: asked for in a word or two, then the ways out; never the same question again.
  const other = chat(); await other.say('امن، سنتين، الدقهلية'); await other.say('1'); await other.say('ولا وظيفة'); has(await other.say('3'), 'تحب أدوّرلك على شغل إيه؟');
  has(await other.say('عايز اركب مع حد بيوصل حاجات وانزلها معاه'), 'مفهمتش الشغلانة'); has(await other.say('اللي بيركب مع العربيه ده'), 'الاختيار الأول : 1️⃣');
  // A job Sanad has no ads for is said to be so by its name, first time and every time; «مفهمتش الشغلانة» is for words that name no job.
  const smith = chat(); await smith.say('السلام عليكم'); has(await smith.say('سمكري سيارات'), 'للأسف «سمكري سيارات» لسه مش عندي', 'الاختيار الأول : 1️⃣'); await smith.say('1'); has(await smith.say('سمكري'), 'للأسف «سمكري» لسه مش عندي');
  for (const [said, roleId] of [['Data Analysis', 'tech_data'], ['هندسة برمجيات', 'tech_software'], ['شيال', 'scm_worker'], ['تحميل وتنزيل', 'scm_worker'], ['شبكات', 'eng_telecom']] as const) {
    const c = chat(); await c.say('السلام عليكم'); lacks(await c.say(said), 'مفهمتش', 'لسه مش عندي'); assert.equal(c.state.jobSearch!.field?.roleId, roleId, said);
  }
  const lost = chat(); await lost.say('السلام عليكم'); has(await lost.say('كلام مش مفهوم'), 'مفهمتش الشغلانة');
  // The same words are no job where the job was not asked for.
  const bank = chat(); await bank.say('محاسب، سنتين، القاهرة'); await bank.say('1'); lacks(await bank.say('في جيم جنبي'), 'لسه مش عندي');
  // A craft with no ads of its own is not «عمال إنتاج».
  has(await chat().say('صنايعي الوميتال من اسكندرية'), 'لسه مش عندي');
  console.log('✓ the first evening: their own place, the years, the pay, weak English');
}

async function theOffer() {
  const { c, offer } = await toOffer(); lacks(offer, 'ذكاء');
  has(await c.say('هو أنا اللي هدفع؟'), 'أيوه، إنتي اللي بتدفعي لـCVeeez 250 جنيه', '«نبدأ»'); has(await c.say('السعر كام'), 'أسبوع بـ250 جنيه، أو شهر بـ900 جنيه.');
  has(await c.say('مش عايزة'), 'يهمّني أعرف'); has(await c.say('1'), 'أسبوع بـ250 جنيه', '«نبدأ»');
  has(await c.say('باقات'), '*المدة التانية : 2️⃣* شهر بـ900 جنيه'); has(await c.say('2'), 'اختيارك: شهر بـ900 جنيه.', 'لو موافقة، اختاري الطريقة:');
  has(await c.say('مش موافقة'), 'مش هسجّل أي بيانات'); assert.equal(c.state.stage, 'refused'); assert.equal(c.state.consent, null);
  has(await c.say('موافقة'), 'اختاري الطريقة'); has(await c.say('2'), '1. اسمك الثلاثي', '«خلصت»');
  has(await c.say('منى علي حسن 26 سنة شبرا دبلوم تجارة'), 'وصلني'); has(await c.say('اشتغلت كاشير سنة في سوبر ماركت'), 'وصلني'); has(await c.say('خلصت'), 'المبلغ: 900 جنيه');
  has(c.state.cvSource![0].text!, 'كلام العميل عن نفسه:', 'كاشير سنة في سوبر ماركت'); lacks(c.state.cvSource![0].text!, 'لسه مشتغلش');
  const early = (await toOffer()).c; await early.say('نبدأ'); await early.sayUndelivered('خصوصية');
  const { c: pay } = await toOffer(); has(await pay.say('ادفع ازاي'), 'المبلغ: 250 جنيه'); lacks(pay.state.guided?.ready ? 'ready' : '', 'ready');
  await pay.send('image'); has(await pay.activate(), 'فاضل بياناتك عشان أكتب الـCV.', 'اختاري الطريقة');
  has(await pay.say('1'), 'السؤال الأول'); for (const said of ['منى علي حسن', '26', 'شبرا', 'دبلوم 2019', 'أول مرة']) await pay.say(said);
  has(await pay.say('1'), 'بياناتك كملت ✅ بكتب الـCV دلوقتي'); assert.equal(pay.state.stage, 'cv_review'); has(await pay.tick(), '[CV.pdf]');
  has(pay.state.cvSource![0].text!, 'لسه مشتغلش قبل كده');
  const off = await toOffer({ terms: null }); assert.equal(off.c.state.owner, 'human', 'no price, no offer: the team');
  console.log('✓ the offer: who pays, the price, a longer period, a refusal, everything at once and the money before the data');
}

async function theQuestions() {
  const { c, first } = await toQuestions(); has(first, 'السؤال الأول');
  has(await c.say('منى'), 'محتاج الاسم زي البطاقة'); has(await c.say('منى علي حسن'), 'السؤال التاني');
  has(await c.say('كتير'), 'اكتبي سنّك بالأرقام'); has(await c.say('مواليد 2000'), 'السؤال التالت'); assert.equal(c.state.guided!.cv!.age, 26);
  has(await c.say('بكام الاشتراك؟'), '250'); assert.equal(c.state.guided!.ask, 'home', 'a question of theirs is no address');
  has(await c.say('طوخ، القليوبية'), 'السؤال الرابع'); has(await c.say('معهد فني\n2021'), 'السؤال الخامس'); assert.equal(c.state.guided!.cv!.education, 'معهد فني، 2021');
  await c.say('كاشير في سوبر ماركت'); await c.say('سنة ونص'); has(await c.say('بحاسب الزباين، وبرتب الرفوف'), 'اشتغلتي في مكان تاني؟');
  await c.say('بياعة في محل هدوم'); await c.say('6 شهور'); await c.say('اكتبه انت'); has(await c.say('1'), 'اشتغلتي في مكان تاني؟'); has(await c.say('لا'), 'السؤال الأخير');
  has(await c.say('01000000009'), 'فاضل الدفع');
  const text = c.state.cvSource![0].text!; has(text, '1. كاشير في سوبر ماركت\nالمدة: سنة ونص\n- بحاسب الزباين\n- وبرتب الرفوف\n2. بياعة في محل هدوم\nالمدة: 6 شهور\n- استقبال العملاء', '01000000009');
  // What follows the answer in a second message is not the next answer.
  const { c: fast } = await toQuestions(); await fast.sayUndelivered('منى علي حسن'); await fast.say('26'); await fast.sayUndelivered('شبرا'); assert.equal(await fast.say('شارع المدارس'), '');
  assert.equal(fast.state.guided!.cv!.home, 'شبرا، شارع المدارس'); has(await fast.say('دبلوم تجارة 2019'), 'السؤال الخامس');
  // A man is asked about the service, and an age said earlier is not asked again.
  const m = chat(); await m.say('كاشير، سنتين، القاهرة، عندي 25 سنة'); await m.say('1'); await m.say('1'); await m.say('نبدأ'); await m.say('1');
  has(await m.say('علي حسن محمد'), 'السؤال التاني: ساكن فين؟'); await m.say('شبرا'); await m.say('دبلوم'); has(await m.say('أول مرة'), 'موقفك من التجنيد'); has(await m.say('مش فاكر'), 'اكتب واحدة من دول');
  has(await m.say('اديت الخدمة'), 'السؤال الأخير'); await m.say('ده'); has(m.state.cvSource![0].text!, 'الموقف من التجنيد: أدى الخدمة'); assert.equal(m.state.profile!.militaryStatus, 'completed');
  // No model to write the lines, no lines invented.
  const { c: bare } = await toQuestions({ duties: null }); for (const said of ['منى علي حسن', '26', 'شبرا', 'دبلوم', 'كاشير', 'سنة']) await bare.say(said); has(await bare.say('اكتبه إنت'), 'اشتغلتي في مكان تاني؟');
  // A voice note is heard after the consent only, and an old CV that cannot be read turns into the questions.
  const v = chat(); has(await v.send('voice'), 'مش بقدر أسمع التسجيلات'); assert.equal(v.calls.length, 0);
  const { c: old } = await toOffer({ claim: 'used' }); has(await old.send('pdf'), 'وصلني الملف.'); has(await old.say('نبدأ'), 'أقرا الـCV اللي بعتيه'); has(await old.say('3'), 'مقدرتش أقرا الملف', 'السؤال الأول');
  console.log('✓ the questions: second tries, side questions, two messages, several jobs, the service, no model, voice and an old CV');
}

/** What is no answer is never written down as one, and a person comes after the second time. */
async function noAnswers() {
  const steps = ['منى علي حسن', '26', 'شبرا، القاهرة', 'دبلوم تجارة 2019', 'كاشير في سوبر ماركت', 'سنة', 'بحاسب الزباين'], asks = ['name', 'age', 'home', 'education', 'job', 'lasted', 'duties'];
  for (const [i, ask] of asks.entries()) {
    const { c } = await toQuestions(); for (const said of steps.slice(0, i)) await c.say(said);
    assert.equal(c.state.guided!.ask, ask); const saved = structuredClone(c.state);
    for (const said of ['تسلمي', 'السلام عليكم', 'مش فاهمة', 'ازيك', '؟', '3', 'هتبعت امتى', 'مساعدة', 'تمام', 'اكتب ايه', '🙏', 'ايوه', 'مش عايزة اكمل', 'اعمل ايه', 'عايزة اعدل السي في', 'ضيف كورس']) {
      if (ask === 'duties' && said === 'مش فاهمة') continue;
      c.state = structuredClone(saved); const out = await c.say(said);
      assert.equal(c.state.guided!.ask, ask, `«${said}» is no ${ask}: ${out}`); assert.deepEqual({ ...c.state.guided!.cv }, { ...saved.guided!.cv }, `«${said}» is not kept`); assert.ok(out);
    }
    if (ask === 'age') continue; // the one fact the CV can do without
    c.state = structuredClone(saved); let out = ''; for (let n = 0; n < 8 && c.state.owner === 'sanad' && c.events.at(-1) !== 'handoff_requested'; n++) out = await c.say('🙏🙏 3');
    assert.ok(c.state.guided!.ask === ask, `never forced past ${ask}: ${out}`);
  }
  const { c: far } = await toQuestions(); await far.say('منى علي حسن'); await far.say('26'); has(await far.say('عزبة التل'), 'مثال: شبرا، القاهرة'); has(await far.say('عزبة التل'), 'السؤال الرابع');
  assert.equal(far.state.guided!.cv!.home, 'عزبة التل', 'a village nobody knows, said twice');
  const { c: more } = await toQuestions(); for (const said of steps) await more.say(said); has(await more.say('اه'), 'اسم المكان التاني'); has(await more.say('محل هدوم'), 'قعدتي هناك'); assert.equal(more.state.guided!.cv!.jobs[1].work, 'محل هدوم');
  for (const work of ['كاشير في سوبر ماركت', 'مندوب مبيعات', 'محصل في شركة الكهربا', 'شركة فودافون', 'خدمة عملاء في فودافون', 'مدخل بيانات', 'مدرسة خاصة', 'سكرتيرة في عيادة', 'مصنع ملابس', 'محل موبايلات', 'عند دكتور اسنان', 'مشغل خياطة', 'فرد امن', 'السلام مول', 'مطعم', 'تعديل صور في استوديو', 'حضانة']) {
    const { c: one } = await toQuestions(); for (const said of steps.slice(0, 4)) await one.say(said); has(await one.say(work), 'قعدتي هناك قد إيه'); assert.equal(one.state.guided!.cv!.jobs[0].work, work);
  }
  for (const name of ['انا منى علي حسن', 'محمد عبد السلام', 'سلام محمد سلام', 'أمل نور الدين', 'Mona Ali Hassan', 'آية محمد علي', 'اية السيد حسن', 'آيه محمود سالم', 'صباح فؤاد علي', 'صباح جمال محمد', 'صباح رضا حسن', 'انا آية سمير حسن']) { const { c: one } = await toQuestions(); has(await one.say(name), 'السؤال التاني'); }
  for (const said of ['ok', 'تمام', 'اه كله حصل', '1', '👍']) { const { c: one } = await toQuestions(); for (const line of steps.slice(0, 6)) await one.say(line); await one.say('اكتبه إنت'); has(await one.say(said), 'اشتغلتي في مكان تاني؟'); assert.equal(one.state.guided!.cv!.jobs[0].duties!.length, 3, said); }
  for (const said of ['نفس الاسم', 'اللي عندك', 'زي ما هو', 'اية المطلوب', 'صباح الخير', 'صباح الورد', 'بدون اسم', 'سيبها فاضية']) { const { c: one } = await toQuestions(); await one.say(said); assert.equal(one.state.guided!.cv?.name, undefined, said); }
  const three = [{ titleAr: 'كاشير', employerAr: 'مول النيل' }, { titleAr: 'كاشير', employerAr: 'سوق النور' }, { titleAr: 'بائع', employerAr: null }] as never;
  for (const [said, at] of [['عايز وظايف تانية', null], ['عايز وظيفة تانية', null], ['الوظيفة التانية', 1], ['التانية', 1], ['معايا رخصة درجة اولى', null], ['3ayez a3adel el cv', null], ['رقم 2', 1], ['النيل', 0], ['٣', 2]] as const) {
    const pick = hear.pickedJob(said, three); assert.equal(pick === null || pick === 'many' ? null : pick.at, at, said);
  }
  assert.ok(hear.wantsNone('عايزة وظايف تانية')); assert.ok(!hear.wantsNone('عايز شغل تاني في الأمن'));
  const { c: thanks } = await toOffer(); has(await thanks.say('محدش رد'), 'أنا معاكي دلوقتي');
  const known = Object.values(copy).filter((text): text is string => typeof text === 'string').join('\n') + copy.howItWorksAr(TERMS as never) + copy.staysLineAr('human_request', false, null) + copy.staysLineAr('unclassified', false, null) + copy.staysLineAr('price', false, null) + copy.masterContactAsk(['email']) + copy.refundAnswerAr(TERMS as never) + Object.values(copy.EARLY_ANSWERS).join('\n');
  for (const [man] of say.FOR_WOMAN) assert.ok(known.includes(man), `«${man}» is still a text of ours`);
  console.log('✓ a greeting, a question or «مش فاهمة» is never written down as an answer');
}

async function leaving() {
  const { c } = await toQuestions(); await c.say('منى علي حسن');
  has(await c.say('وقف'), 'مش هنبعتلك رسايل'); has(await c.say('كمّل'), 'السؤال التاني: سنّك كام؟'); has(await c.say('26'), 'السؤال التالت');
  has(await c.say('عايزة اكلم حد'), 'وصّلت'); assert.equal(c.state.guided!.cv!.home, undefined, 'asking for a person is no address');
  has(await c.say('امسحي بياناتي'), 'تأكيد قبل المسح'); has(await c.say('1'), 'تمام ✅ وقفنا'); assert.equal(c.state.guided ?? null, null); assert.equal(JSON.stringify(c.state).includes('منى'), false);
  const { c: taken } = await toQuestions(); await taken.input({ kind: 'human_took_over', atMs: taken.now } as never); assert.equal(taken.state.owner, 'human');
  assert.equal(await taken.say('منى علي حسن'), '', 'the staff member has the chat');
  console.log('✓ stop, a person, erasure and a staff member in the middle of the questions');
}

/** #170: the search goes by field, place, level and pay. A bed, a bus or the hours are what each ad says, and nobody is told otherwise. */
async function nothingPromised() {
  const said = say.notSearchedAr(false), paid = say.notSearchedAr(true), first = 'انا بنت عايزة شغل نظافة، من غير خبرة، القاهرة';
  const c = chat({ jobs: [[job(1), job(2, {}, { hoursAr: 'من 9 الصبح لـ5 العصر' }), job(3)], [job(4), job(5)], [job(6)]] });
  await c.say(first); has(await c.say('عايزة سكن'), said, 'لو صح، اكتبي 1'); await c.say('1');
  for (const wish of ['عايزة شغل فيه سكن', 'فيه سكن؟', 'عايزة مواعيد الصبح بس', 'فيها مواصلات']) has(await c.say(wish), said, '«ولا وظيفة»');
  has(await c.say('المواعيد؟'), 'من 9 الصبح لـ5 العصر'); has(await c.say('عايزة شغل فيه سكن في الجيزة'), said, 'وظيفة 4');
  await c.say('ولا وظيفة'); has(await c.say('المواعيد'), said, '1 للمكان'); has(await c.say('المواصلات صعبة'), 'أنهي محافظة');
  const { c: offer } = await toOffer(); for (const wish of ['لو اشتركت هتجيبولي شغل فيه سكن', 'فيه مواصلات؟']) has(await offer.say(wish), paid, '«نبدأ»');
  const ask = chat(); has(await ask.say('شغل نظافة فيه سكن'), said, 'فهمت: عامل نظافة'); lacks(await chat().say('عامل نظافة السكن القاهرة من غير خبرة'), said); lacks(await chat().say('بسكن في طنطا'), said);
  console.log('✓ housing, transport and hours are never promised');
}

/** What people ask before they agree, when no model may read it: each gets its own answer, and the question of the step under it (first simulator run, 2026-12-25). */
async function askedBeforeTheYes() {
  const at = async (offer: boolean) => { const c = chat(); await c.say('شغل نظافة، سنتين، القاهرة'); await c.say('1'); if (offer) await c.say('1'); return c; };
  const both: [string, string][] = [['انتوا بتجيبوا الوظايف دي منين؟', 'نزّلتها شركات على مواقع وقنوات التوظيف'], ['الوظيفة دي لسه متاحة؟', 'مقدرش أأكد إن الشركة لسه مختارتش حد'],
    ['ليه ادفع وانا ممكن ادور لوحدي', 'لوحدك مجانًا.\nاللي بتدفعه لـCVeeez'], ['هستفيد ايه؟', 'CV مخصوص لكل وظيفة'], ['ينفع ادفع بعد ما اشتغل؟', 'بيتدفع قبل ما نبدأ'], ['ينفع ادفع نص المبلغ؟', 'أسبوع بـ250 جنيه'],
    ['ممكن استرد فلوسي؟', 'استرجاع المبلغ'], ['لو مجاش 7 وظايف؟', 'أقل من 7 وظايف، بنزوّدلك أسبوع'], ['طب لو متعينتش؟', 'التعيين قرار الشركة'], ['هيكلموني امتى؟', 'الرد بييجي من الشركة نفسها'],
    ['مين بيقدملي انا ولا انتوا؟', 'ربطت Gmail، بقدّم من إيميلك بعد موافقتك'], ['فيه تأمينات؟', 'اللي مكتوب في الإعلان بس'], ['لازم خبرة؟', 'عادي من غير خبرة'], ['فين مقركم؟', 'أونلاين هنا على واتساب'],
    ['التقديم فين؟', 'لينك أو رقم في الإعلان'], ['اسم الشركة ايه؟', 'سيتي مول'], ['ايه المطلوب مني؟', 'خد بياناتك'], ['المطلوب ايه؟', 'خد بياناتك'], ['الشغل ده لسه موجود؟', 'مقدرش أأكد'], ['انا عندي 45 سنة ينفع؟', 'سند من سن 18 سنة'], ['معايا cv جاهز', 'هنستخدمه. هطلبه منك بعد']];
  for (const offer of [false, true]) for (const [question, answer] of both) {
    const c = await at(offer), text = await c.say(question);
    has(text, answer, offer ? '«نبدأ»' : 'ولا وظيفة'); assert.equal(c.state.owner, 'sanad', question); assert.equal(c.state.unknownCount, 0, question);
    lacks(text, 'المكان حسب');
  }
  // The pay is too low: the number they want is asked, never the same list again.
  for (const offer of [false, true]) for (const low of ['المرتبات دي قليلة عليا', 'المرتب مش كفاية', 'عايز مرتب اعلى من كده']) {
    const c = await at(offer); assert.equal(await c.say(low), 'عايز المرتب يبدأ من كام؟ مثال: 6000');
    await c.say('9000'); assert.equal(c.state.guided!.minSalary, 9000);
  }
  // A no to the CV is not an order for one, and an order still is.
  for (const no of ['مش محتاج cv', 'عايز الوظيفة بس من غير cv', 'مش عايز سيفي']) {
    const c = await at(false); has(await c.say(no), 'مش شرط عشان تشوف الوظايف', 'ولا وظيفة'); assert.equal(c.state.owner, 'sanad');
    has(await (await at(true)).say(no), 'ضمن الاشتراك');
  }
  const order = await at(false); has(await order.say('عايز اعمل cv'), 'بعتّ طلبك للفريق');
  // No money was asked for yet, and «هفكر» is left in peace.
  has(await (await at(false)).say('مش معايا فلوس'), 'مش مطلوب منك تدفع حاجة دلوقتي', 'ولا وظيفة');
  assert.equal(await (await at(false)).say('هفكر وارد عليك'), copy.LATER);
  // Nobody here knows: said plainly, with the way to a person, who is then called.
  const c = await at(true); has(await c.say('هو المدير اسمه ايه؟'), 'مش عندي إجابته', '«عايز أكلم موظف»', '«نبدأ»');
  await c.say('عايز أكلم موظف'); assert.ok(c.events.includes('staff_told'));
  // Asked in the first message, in the middle of the data, and before the yes.
  has(await chat().say('الوظايف دي منين؟'), 'مساء الخير', 'مواقع وقنوات التوظيف', 'اكتبلي 3 حاجات');
  const m = await at(true); await m.say('نبدأ'); has(await m.say('هستفيد ايه؟'), 'CV مخصوص لكل وظيفة', '1'); assert.equal(m.state.consent, null);
  // The same words with a field in them are a search.
  const s = await at(false); lacks(await s.say('لو مفيش وظايف نظافة، شوفلي كاشير في الجيزة؟'), 'بنزوّدلك');
  const { c: her } = await toOffer(); has(await her.say('ممكن استرد فلوسي؟'), 'لو عايزة تسأليهم اكتبي «عايزة أكلم موظف»'); has(await her.say('هستفيد ايه؟'), 'تقدري تدوّري وتقدّمي لوحدك');
  for (const text of ['ايه الفرق بين الاسبوع والشهر؟', 'كاشير', 'نبدأ', '1', 'القاهرة', 'عايز شغل في شركة كويسة', 'ايه الوظايف المتاحة؟', 'المؤهل المطلوب ايه؟', 'ايه المطلوب في الوظيفة؟', 'الشغل مضمون؟']) assert.equal(hear.asked(text), null, text);
  console.log('✓ what they ask before the yes has its own answer');
}

/** The question names the companies (the owner approved the words on 2026-12-25), so a yes to it opens the pool (#166), and a no to the sharing closes it alone. */
async function privacyAndCompanies() {
  const inPool = (state: FunnelState) => talentRow('c1', { subjectId: 'x', purge: null, updatedAtMs: 0, gateway: { conversationId: 'g', session: 's' } as never, state });
  const { c } = await toOffer(); await c.say('نبدأ');
  for (const said of ['خصوصية', 'بياناتي بتروح فين', 'هتعملوا ايه بالبيانات']) { const text = await c.say(said); has(text, copy.PRIVACY_DETAILS, 'رقم الطريقة'); lacks(text, '1️⃣ موافق'); }
  has(await c.say('1'), 'السؤال الأول'); assert.equal(c.state.consent!.version, 'consent-g2'); assert.ok(sharesWithEmployers('consent-g2')); assert.equal(inPool(c.state), null, 'nothing to show before the answers');
  for (const said of ['منى علي حسن', '26', 'طوخ، القليوبية', 'معهد فني 2021', 'لسه مشتغلتش']) await c.say(said);
  if (!c.state.profile) await c.say('01000000009');
  const row = inPool(c.state)!; assert.ok(row, 'the answers make a candidate'); assert.deepEqual(row.education, ['معهد فني 2021']); assert.equal(row.governorate, 'qalyubia');
  const card = JSON.stringify(talentCard(row, 'a'.repeat(24))); for (const hers of ['منى', 'طوخ', '01000000009', 'معهد']) assert.ok(!card.includes(hers), hers);
  has(await c.say('ماتبعتوش رقمي لشركات'), copy.NO_SHARING); assert.equal(inPool(c.state), null); has(await c.say('خصوصية'), copy.PRIVACY_DETAILS_JOBS_ONLY);
  // Said at the question itself: the data is still theirs to give for the CV.
  const keeps = (await toOffer()).c; await keeps.say('نبدأ');
  const kept = await keeps.say('ماتبعتوش ملفي لشركات'); has(kept, copy.NO_SHARING, 'رقم الطريقة'); lacks(kept, '1️⃣ موافق'); assert.ok(keeps.state.noSharingAtMs); assert.equal(keeps.state.consent, null);
  has(await keeps.say('1'), 'السؤال الأول'); assert.ok(keeps.state.noSharingAtMs); has(await keeps.say('خصوصية'), copy.PRIVACY_DETAILS_JOBS_ONLY, 'اسمك');
  const middle = await keeps.say('ماتبعتوش رقمي لشركات'); has(middle, copy.NO_SHARING, 'اسمك'); assert.equal(keeps.state.guided!.cv?.name, undefined, 'and it is nobody\'s name');
  has(await keeps.say('منى علي حسن'), 'السؤال التاني');
  const early = chat(); await early.say('السلام عليكم'); has(await early.say('خصوصية'), copy.PRIVACY_DETAILS);
  const no = (await toOffer()).c; await no.say('نبدأ'); await no.say('مش موافقة'); assert.equal(no.state.consent, null); has(await no.say('خصوصية'), copy.PRIVACY_DETAILS);
  // Asked with the first wording, answered after the new one went live: they agreed to what they read.
  const first = 'محتاج بياناتك عشان أكتب الـCV. هقراها بالذكاء الاصطناعي، وبتتخزّن على سيرفرات خارجية، وبنمسحها لو طلبتي.';
  assert.equal(consentNoticeVersion(`تمام. ${first}\n\nلو موافقة، اختاري الطريقة:`), 'consent-g1'); assert.equal(sharesWithEmployers('consent-g1'), false);
  const old = (await toOffer()).c; await old.say('نبدأ'); old.state.processingNotice!.version = 'consent-g1';
  has(await old.say('خصوصية'), copy.PRIVACY_DETAILS_JOBS_ONLY); has(await old.say('1'), 'السؤال الأول'); assert.equal(old.state.consent!.version, 'consent-g1');
  for (const f of [false, true]) for (const hasFile of [false, true]) { const text = say.methodAr(hasFile, f);
    assert.equal(consentNoticeVersion(`تمام. ${text}`), 'consent-g2'); assert.equal(consentNoticeVersion(text.replace(' ورقمك لشركات', ' لشركات')), null, 'other words are not this notice'); }
  console.log('✓ privacy and companies: the yes that names them, the no to them alone, and the first wording');
}

const chosen = (c: ReturnType<typeof chat>): string | undefined => c.state.guided?.chosen?.vacancyId;

/** #181: a question about a job, a new wish and «التلاتة كويسين» choose nothing. 11 of 48 «choices» were one of these, and each got the price (Dec 25-28). */
async function aQuestionIsNoChoice() {
  const list = [job(1, { titleAr: 'مودريتور شباب', employerAr: 'مصنع الناصر' }), job(2, { titleAr: 'كول سنتر عربي', employerAr: 'بنك مصر' }, { salaryAr: '8000 جنيه' }), job(3, { titleAr: 'ويتر', employerAr: 'مطعم النور' })];
  const at = async () => { const c = chat({ jobs: [list] }); await c.say('خدمة عملاء، سنتين، القاهرة'); has(await c.say('1'), 'مودريتور شباب', 'كول سنتر عربي', 'ويتر'); return c; };
  for (const said of ['رقم 2 فين في الجيزه', 'يعنى ايه مودريتور', 'أنهى منهم له مواصلات ذهاب وعوده', 'ممكن رقم واحد اعرف المكان فين بالظبط والتفاصيل', 'رقم 2 هي الوظيفه ايه', 'هو في انهي حته', 'ممكن رقم المدرسه',
    'وظيفه في الشيخ زايد لو سمحت', 'بص انا عاوز شغل معاك فيها مواصلات', 'مثلا اركب من عند كشري هند', 'دي مهنيه انا معيه رخصه قياده خاصه', 'العشر من رمضان بالنسبه لي بعيده اقرب مكان لي يا اما محافظه الفيوم', 'الثلاثه كويسين', 'تانية ثانوي، ولم أكمل', 'عايز انزل جنب واحد بيسوق عربيه', 'مفيش أمن في مصنع في بورسعيد', 'او مشرف في مصنع']) {
    const c = await at(), text = await c.say(said);
    assert.equal(chosen(c), undefined, `«${said}» chose a job: ${text}`); lacks(text, '250'); assert.ok(text, said); assert.equal(c.events.includes('job_chosen'), false, said); assert.equal(c.state.owner, 'sanad', said);
  }
  { const c = await at(); has(await c.say('رقم 2 المرتب كام؟'), '8000 جنيه'); assert.equal(chosen(c), undefined); has(await c.say('عايز تفاصيل رقم 2'), 'كول سنتر عربي', '8000 جنيه'); assert.equal(chosen(c), undefined); has(await c.say('2'), 'كول سنتر عربي'); assert.equal(chosen(c), 'v2'); }
  { const c = await at(); has(await c.say('عايز رقم 2 بس المرتب كام'), '8000 جنيه', 'اكتب رقمها'); await c.say('رقم 2'); assert.equal(chosen(c), 'v2', 'the pay first, then the choice'); }
  { const c = await at(); await c.say('الثلاثه كويسين'); await c.say('1'); assert.equal(chosen(c), 'v1', 'which of them, then'); }
  // The second review's: other shapes of a question, and a no to one job by its number.
  for (const said of ['رقم 2 ينفع للطلبة', 'رقم 2 متاحة لسه', 'عايز اسأل عن رقم 2 فيها سكن', 'يعني اي مودريتور', 'تمام يعني ايه مودريتور', 'رقم 2 بعيدة عليا', 'هل ينفع أقدم على رقم 2', 'هل رقم 2 مناسبة للبنات', 'رقم 2 كويسة بس بعيدة عليا', 'عايز شغل في الجيزة من الساعة 2']) { const c = await at(), text = await c.say(said); assert.equal(chosen(c), undefined, `«${said}»: ${text}`); lacks(text, '250'); }
  { const c = chat({ jobs: [list, [job(4)]] }); await c.say('خدمة عملاء، سنتين، القاهرة'); await c.say('1'); has(await c.say('عايز شغل في الجيزة بمرتب كام في الشهر'), 'وظيفة 4'); assert.equal(c.state.jobSearch?.place?.governorate, 'giza', 'another place is a search, no question about these ads'); }
  for (const [said, id] of [['رقم اتنين كويسة', 'v2'], ['رقم تلاته مناسبه', 'v3'], ['ماشي خليك في مصنع الناصر هنيجي بكره', 'v1'], ['عايز شغل المودريتور', 'v1'], ['عايز رقم 2 سني 25 سنة', 'v2'], ['التانية بعيدة بس مناسبة', 'v2'], ['1', 'v1'], ['رقم 1', 'v1'], ['الاولى', 'v1'], ['رقم3', 'v3'], ['٣', 'v3'], ['كول سنتر عربي للبنك', 'v2'], ['ويتر تقديم صح', 'v3'], ['أنا هقدم على رقم 2', 'v2'], ['انا عايز التانية', 'v2'], ['التانيه كويسه', 'v2']] as const) {
    const c = await at(), text = await c.say(said); assert.equal(chosen(c), id, `«${said}»: ${text}`);
  }
  console.log('✓ a question about a job is answered and chooses nothing; a real choice still does');
}

const YOUNG = 'من سن 18 سنة، فمش هينفع';
/** #182: the ad's own age and degree, before the price and before the payment. */
async function whoTheAdTakes() {
  const young = job(1, { titleAr: 'مندوب مبيعات' }, { ageMin: 20, ageMax: 30 }), open = job(2, { titleAr: 'كاشير' }, { ageMin: 21, ageMax: 50 }), high = job(3, { titleAr: 'محاسب' }, { degreeAr: 'بكالوريوس' }), later = job(4, { titleAr: 'أمين مخزن' });
  const at = async (over: ChatConfig = {}) => { const c = chat({ jobs: [[young, open, high], [open, high, later], []], ...over }); await c.say('مبيعات، سنتين، القاهرة'); has(await c.say('1'), 'اكتب رقمها'); return c; };
  for (const said of ['الأولى مناسبة بس السن 42', 'انا عمري 42 سنه']) {
    const c = await at(), text = await c.say(said); lacks(text, '250', 'مندوب مبيعات'); has(text, 'كاشير', 'أمين مخزن'); assert.equal(chosen(c), undefined, said); assert.equal(c.state.guided!.age, 42);
  }
  for (const [said, degree] of [['معايا دبلوم صنايع', 2], ['تعليم متوسط', 2], ['مؤهل فوق متوسط', 3], ['خريج كلية حقوق', 4], ['من غير مؤهل عالي معايا دبلوم', 2], ['انا مش متعلم', 0], ['معايا مؤهل اعدادية', 1], ['تانية ثانوي، ولم أكمل', null], ['انا تانيه ثانوي منازل', null], ['طالب في كلية تجارة', null], ['مدرس ثانوي', null], ['مفيش شهادة خبرة', null], ['لازم بكالوريوس؟', null], ['انا معايا دبلوم مش بكالوريوس', 2], ['انا معايا دبلوم ينفع ولا بكالوريوس', 2], ['معايا دبلوم وعايز شغل من غير مؤهل', 2], ['مش معايا بكالوريوس', null], ['معايا بكالوريوس تجارة', 4], ['عايز شغل من غير مؤهل', 0], ['تجارة', null]] as const) assert.equal(hear.saidDegree(said), degree, said);
  for (const [said, age, years] of [['انا عمري 15 سنه', 15, null], ['عندي 16 سنة', 16, null], ['انا عمري 15سنه', 15, null], ['عندي 16 سنة من الجيزة', 16, null], ['بقالي 20 سنة في المجال', null, 20], ['عندي 15 سنة في المبيعات', null, 15], ['مكتوب لحد 30 سنة وانا 35', 35, null], ['مكتوب من 20 ل 30 سنة', null, null], ['انا 28 سنه', 28, null], ['عندي 16 سنة وعايز شغل', 16, null], ['السن 20-30', null, null], ['مطلوب كاشير السن 25 سنة', null, null], ['سن49', 49, null], ['عندي 15 سنة خبرة', null, 15], ['عمري 45 سنه وخبره 20 سنه', 45, 20], ['سني 25 وخبرة 3 سنين', 25, 3]] as const) assert.deepEqual([hear.saidAge(said), hear.saidYears(said)], [age, years], said);
  // An age, somebody else's, years of work, and the rule itself.
  for (const [said, age] of [['والدي عنده 45 سنة', null], ['والدي عنده 45 سنة وانا 17 سنة', 17], ['عندي بنت في سن 17 سنة وعايزة شغل', null], ['انا 16 سنة خبرة', null], ['عندي 25 سنة ومعنديش خبرة', 25], ['انا عندي 40 سنة وشغال سواق', 40], ['انا عندي 17 سنة في تانية ثانوي', 17], ['شغال نجار عندي 25 سنة', null], ['35 سنة وعندي بنت', 35], ['انا 1', null], ['عمري ما اشتغلت', null], ['ده لبنتي\nانا ابلغ من العمر ٥٠ عاما', 50], ['انا ام عندي ولد\nعندي ٤٢ سنه', 42], ['عايز عقد عمل لابني 24سنة', 24], ['أنا عندي ١٧، أدفع إزاي؟', 17], ['أنا عندي ١٧ سنة، في شغل ليا؟', 17], ['أنا عندي ١٧ سنة في القاهرة', 17], ['انا عندي 16 سنة في المبيعات', null], ['سني 18 إلا شهرين', 17], ['أنا عندي ٣٥ سنة وبشتغل من وعمري ١٦ سنة', 35], ['اشتغلت كاشير وعمري 17 سنة', 17], ['انا عندي 20 الف', null], ['عندي 22 سنه من غير خبره', 22]] as const) assert.equal(hear.saidAge(said), age, said);
  for (const [said, age] of [['هو لازم 18 سنة؟', null], ['يعني 18 سنة', null], ['اخويا 25 سنة هو اللي هيدفع', null], ['25 سنة خبرة', null], ['لا 35 سنة', 35], ['35', 35], ['سني 16', 16], ['1', null]] as const) assert.equal(hear.ageNow(said, 17), age, said);
  assert.equal(hear.saidLicence('دي مهنيه انا معيه رخصه قياده خاصه'), 'private');
  { const c = await at({ jobs: [[young, open, high], [young, open, later]] }), text = await c.say('معايا دبلوم تجارة'); lacks(text, 'محاسب', '250'); has(text, 'تمام.', 'مندوب مبيعات', 'كاشير'); assert.equal(c.state.guided!.degree, 2);
    const guide = c.calls.filter(call => call.name === 'suggestJobs').at(-1)!.args[2] as { degree?: number; exclude?: string[] }; assert.equal(guide.degree, 2); assert.ok(!guide.exclude?.includes('v1'), 'what fits them may come back'); }
  { const c = await at(); has(await c.say('معايا بكالوريوس تجارة'), 'تمام.', 'اكتب رقمها'); await c.say('3'); assert.equal(chosen(c), 'v3', 'a degree the ad takes'); }
  // The offer is on their screen, and only now they say how old they are.
  { const c = await at(); await c.say('1'); assert.equal(chosen(c), 'v1'); const text = await c.say('انا عندي 45 سنة ينفع؟'); lacks(text, '250', 'مندوب مبيعات'); has(text, 'كاشير'); assert.equal(chosen(c), undefined); }
  { const c = await at(); await c.say('2'); const text = await c.say('انا عندي 45 سنة ينفع؟'); assert.equal(chosen(c), 'v2', text); has(text, '«نبدأ»'); }
  // Fifteen years old is an age, not fifteen years of work, and no ad here says it takes them.
  { const c = await at({ jobs: [[young, open, high], [young, open, later], [], []] }), text = await c.say('انا عمري 15 سنه'); lacks(text, '250', 'كاشير', 'أمين مخزن'); assert.equal(c.state.guided!.age, 15); assert.notEqual(c.state.guided!.years, 15); assert.equal(c.events.includes('offer_shown'), false); }
  { const c = chat({ jobs: [[job(1, {}, { ageMin: 16 }), job(2)]] }); const text = await c.say('مبيعات، سنتين، القاهرة، سني 17'); has(text, YOUNG); lacks(text, 'عمال نظافة', 'عامل نظافة مكاتب'); }
  // They say it only in the questions of the CV, before the money: another job, and the questions go on from there.
  for (const [age, back] of [['42', true], ['25', false]] as const) {
    const c = await at(); await c.say('1'); await c.say('نبدأ'); has(await c.say('1'), 'السؤال الأول'); has(await c.say('محمد علي حسن'), 'سنّك كام');
    const text = await c.say(age);
    if (!back) { has(text, 'السؤال التالت'); continue; }
    lacks(text, '250', 'مندوب مبيعات', 'السؤال التالت'); has(text, 'كاشير'); assert.equal(chosen(c), undefined); assert.equal(c.state.guided!.cv!.age, 42);
    await c.say('1'); assert.equal(chosen(c), 'v2'); has(await c.say('نبدأ'), 'ساكن فين'); assert.equal(c.state.guided!.cv!.name, 'محمد علي حسن', 'nothing is asked twice');
  }
  // Said together with something else, at another step, or put in other words by a model: it counts all the same.
  const priced = (text: string, said: string) => assert.ok(!/250|01000000000/u.test(text), `«${said}» got the price: ${text}`);
  { const c = await at(); await c.say('1'); priced(await c.say('سني 17 في الجيزة'), 'سني 17 في الجيزة'); assert.equal(chosen(c), undefined); priced(await c.say('ادفع ازاي'), 'ادفع ازاي'); }
  { const c = await at(); priced(await c.say('رقم 1 كويسة بس سني 17 من القاهرة'), 'سني 17'); assert.equal(chosen(c), undefined); }
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); priced(await c.say('سني 42'), 'سني 42'); priced(await c.say('ادفع ازاي'), 'ادفع ازاي'); assert.equal(chosen(c), undefined); }
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('2'); priced(await c.say('انا محمد حسن عمري 16 سنة ومعايا دبلوم'), 'عمري 16'); priced(await c.say('خلصت'), 'خلصت'); assert.equal(chosen(c), undefined); assert.equal(c.state.guided!.cv!.notes?.length, 1, 'what they wrote is kept'); }
  { const c = await at(); await c.say('2'); await c.say('نبدأ'); await c.say('2'); await c.say('محمد حسن علي\n2. 25\nالمقطم القاهرة\nدبلوم تجارة 2015'); assert.deepEqual([c.state.guided!.age, c.state.guided!.degree, chosen(c)], [25, 2, 'v2']); has(await c.say('خلصت'), '250'); }
  // The age passed the first ad and must still count when the degree brings another list.
  { const c = await at({ jobs: [[high, open], [young, later], []] }); await c.say('1'); await c.say('نبدأ'); await c.say('1'); for (const said of ['محمد علي حسن', '42', 'القاهرة']) await c.say(said); const text = await c.say('دبلوم'); lacks(text, 'مندوب مبيعات', '250'); has(text, 'أمين مخزن'); }
  for (const said of ['سني 15', 'معايا دبلوم']) { const c = chat({ jobs: [[high, job(5, { titleAr: 'محاسب أول' }, { degreeAr: 'عالي', ageMin: 21 })], []] }); await c.say('مبيعات، سنتين، القاهرة'); let text = await c.say(said); if (c.state.guided!.step === 'confirm') text = await c.say('1'); lacks(text, 'محاسب'); }
  { const c = await at({ jobs: [[open, high], []] }); await c.say('1'); assert.equal(chosen(c), 'v2'); }
  { const c = await at({ jobs: [[young, open], [later]] }); await c.say('2'); has(await c.say('انا عندي 45 سنة ينفع؟'), '«نبدأ»'); const text = await c.say('رقم 1'); lacks(text, '250'); assert.notEqual(chosen(c), 'v1', 'the age they gave a minute ago'); }
  { const c = await at({ jobs: [[young, job(6, { titleAr: 'عامل تعبئة' }, { ageMin: 16 })]] }); has(await c.say('انا سني 17 وعايز رقم 2'), YOUNG); assert.equal(chosen(c), undefined, 'the ad takes them, the subscription does not'); }
  { const c = await at({ jobs: [[young, open], [young, open]] }); has(await c.say('سني 15'), YOUNG); assert.deepEqual(c.state.guided!.seen, [], 'what they saw may come back'); has(await c.say('سني 15'), YOUNG); has(await c.say('دلوقتي سني 25'), 'مندوب مبيعات', 'كاشير'); }
  // In the middle of the questions, in several lines at once, and after a month was picked for the first job.
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('1'); await c.say('محمد حسن علي'); priced(await c.say('سني 16 ادفع ازاي'), 'سني 16 ادفع ازاي'); assert.equal(chosen(c), undefined); }
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('3'); await c.say('سني 16'); priced(await c.say('ادفع ازاي'), 'old CV'); }
  { const c = await at({ jobs: [[young, open], [open, high, later], []] }); await c.say('1'); await c.say('نبدأ'); await c.say('1'); await c.say('محمد حسن علي'); const text = await c.say('42\nالقاهرة\nدبلوم'); lacks(text, 'محاسب', '250'); has(text, 'كاشير'); }
  { const c = await at(); await c.say('1'); await c.say('الباقات'); await c.say('2'); await c.say('سني 42'); has(await c.say('1'), '250'); const text = await c.say('ادفع ازاي'); has(text, '250'); lacks(text, '900'); }
  for (const second of ['2. مواليد 2010', '2. 16 عام', '2- 16']) { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('2'); await c.say(`محمد حسن علي\n${second}\n3. القاهرة`); priced(await c.say('خلصت'), second); }
  for (const said of ['ابني 16 سنة', 'ساكن في 16 شارع النصر', 'المرتب 16 الف', 'الشغل 16 ساعة']) { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('1'); await c.say('محمد حسن علي'); await c.say(said); assert.equal(chosen(c), 'v1', said); assert.equal(c.state.guided!.cv!.age, undefined, said); }
  for (const said of ['السن 20-30؟', 'مطلوب مندوب مبيعات السن 25 سنة']) { const c = await at(); await c.say('سني 17'); await c.say(said); assert.equal(c.state.guided!.age, 17, said); }
  { const c = await at(); const text = await c.say('عندي 16 سنة وعايز شغل'); priced(text, 'عندي 16 سنة وعايز شغل'); assert.equal(c.state.guided!.age, 16); }
  // The account is on their screen: nobody is sent back.
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('2'); await c.say('محمد حسن علي، المقطم، دبلوم تجارة'); has(await c.say('خلصت'), '250'); await c.say('سني 42'); assert.equal(chosen(c), 'v1'); }
  // #185: under 18 nothing is sold, wherever they say it, and no reminder follows them. A greeting is answered, a person is reached, a thank you ends it.
  for (const path of [[], ['1'], ['1', 'نبدأ'], ['1', 'نبدأ', '1', 'محمد حسن علي'], ['1', 'الباقات']]) for (const said of ['سني 17', 'انا عمري 16 سنة ينفع اشترك؟']) {
    const c = await at(); for (const step of path) await c.say(step);
    has(await c.say(said), YOUNG); assert.equal(chosen(c), undefined); assert.equal(c.state.guided!.jobs, undefined); assert.equal(c.state.guided!.nudge ?? null, null);
    for (const more of ['1', '2', 'عايز اشترك', 'الاشتراك بكام', 'ادفع ازاي', 'نبدأ', 'عايز شغل كاشير في الجيزة', 'طب ليه']) { const text = await c.say(more); priced(text, more); has(text, YOUNG); }
    lacks(await c.say('تمام شكرا'), '250', 'اكتب رقمها'); c.wait(30 * 3_600_000); assert.equal(await c.tick(), '');
    const older = await c.say('لا قصدي سني 25'); lacks(older, YOUNG); has(older, 'اكتب رقمها');
  }
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('1'); await c.say('محمد حسن علي'); has(await c.say('16'), YOUNG); assert.equal(chosen(c), undefined); }
  // The review of Dec 29: at the age question with the payment in it, below 14, in other words, and what is no age of theirs.
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('1'); await c.say('محمد حسن علي'); const text = await c.say('أنا عندي 17 سنة، ادفع ازاي؟'); priced(text, 'the age question'); has(text, YOUNG); }
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('1'); await c.say('محمد حسن علي'); priced(await c.say('17 وعايز ادفع ازاي'), '17 وعايز ادفع ازاي'); }
  for (const said of ['سني 13 ادفع ازاي', 'انا ١٧ سنة وعايز ادفع ازاي', 'عمري 12 سنة', 'والدي عنده 45 سنة وانا 16 سنة', 'سني 17، انتوا شركة حقيقية؟ ادفع ازاي؟']) { const c = await at(); await c.say('1'); const text = await c.say(said); priced(text, said); has(text, YOUNG); }
  { const c = await at(); await c.say('سني 17'); for (const said of ['والدي عنده 45 سنة', 'اخويا 25 سنة هو اللي هيدفع', 'ادفع ازاي']) { const text = await c.say(said); priced(text, said); has(text, YOUNG); } }
  for (const said of ['عندي بنت في سن 17 سنة وعايزة شغل من البيت', 'اشتغلت من سن 16 سنة وعمري 32 سنة', 'الشغل من سن 17 سنة؟']) { const c = await at(); lacks(await c.say(said), YOUNG); }
  // The same age again, our own «18» said back to us, and in the middle of the questions: none of them opens the price.
  { const c = await at(); await c.say('سني 17'); for (const said of ['17 سنة', '١٧ سنة وعندي خبرة سنتين', 'هو لازم 18 سنة؟', '١٨ إلا شهرين', '١٨ السنة الجاية', '1', 'ادفع ازاي']) { const text = await c.say(said); priced(text, said); has(text, YOUNG); } lacks(await c.say('35 سنة وعندي بنت'), YOUNG); }
  for (const said of ['أنا عندي ١٧، أدفع إزاي؟', 'انا عندي 17 سنة ادفع ازاي', 'انا 17 سنة ومعنديش خبرة ادفع ازاي؟', 'أنا عندي 13 سنة، ادفع ازاي؟']) { const c = await at(); await c.say('1'); priced(await c.say(said), said); const q = await at(); await q.say('1'); await q.say('نبدأ'); await q.say('1'); priced(await q.say(said), 'the name question: ' + said); }
  { const c = await at(); const text = await c.say('بدأت شغل وأنا 16 سنة ودلوقتي عندي 30 سنة'); lacks(text, YOUNG); assert.equal(c.state.guided!.age, 30); }
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('1'); await c.say('محمد حسن علي'); lacks(await c.say('17 سنة خبرة في المبيعات'), YOUNG); }
  // Who we are and where their data goes are still answered, with the line under it and no price.
  { const c = await at(); await c.say('سني 17'); const text = await c.say('انتوا شركة حقيقية؟'); has(text, 'مساعد الوظايف من CVeeez', YOUNG); priced(text, 'trust'); }
  // An age under a picture counts from the next message on.
  { const c = await at(); await c.send('image', 'سني 17'); const text = await c.say('1'); priced(text, 'a caption'); has(text, YOUNG); }
  // Years of work taken for an age: they say so, and the search is back.
  { const c = await at(); has(await c.say('عندي 16 سنة'), YOUNG); lacks(await c.say('لا قصدي خبرة 16 سنة'), YOUNG); }
  // One age for both kinds of chat: an old CV brought them to the card, and the payment comes after it.
  { const old = { track: 'sales', roleIds: ['sales_rep'], years: 2, cityText: 'القاهرة', governorate: 'cairo', metro: null, gender: null, militaryStatus: null, nationality: null, certificates: [], skills: [], currentEmployer: null, summaryAr: 'مندوب مبيعات', facts: [] };
    const c = await at({ profile: old } as unknown as ChatConfig); await c.say('1'); await c.say('نبدأ'); await c.say('3'); await c.send('pdf'); assert.equal(c.state.stage, 'card'); await c.say('سني 17'); for (const said of ['ادفع ازاي', '1', 'صح', 'ادفع ازاي']) priced(await c.say(said), 'the card: ' + said); }
  // The other answers of the same message stay.
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('1'); await c.say('محمد حسن علي'); has(await c.say('17\nشبرا القاهرة\nبكالوريوس تجارة'), YOUNG); has(c.state.guided!.cv!.home!, 'شبرا'); has(c.state.guided!.cv!.education!, 'تجارة'); lacks(await c.say('لا سني 25'), YOUNG); }
  { const c = await at(); await c.say('1'); await c.say('نبدأ'); await c.say('1'); has(await c.say('محمد حسن علي\n17 سنة\nشبرا القاهرة\nثانوية عامة'), YOUNG); assert.equal(c.state.guided!.cv!.name, 'محمد حسن علي'); has(c.state.guided!.cv!.home!, 'شبرا'); has(c.state.guided!.cv!.education!, 'ثانوية'); }
  { const c = await at({ voice: () => 'انا محمد حسن عمري 16 سنة ومعايا دبلوم' }); await c.say('1'); await c.say('نبدأ'); await c.say('2'); has(await c.send('voice'), YOUNG); assert.equal(c.state.guided!.cv!.notes?.length, 1, 'the words of the voice note are kept'); }
  { const c = await at(); await c.say('سني 18'); await c.say('2'); assert.equal(chosen(c) !== undefined || c.state.guided!.step === 'jobs', true); }
  { const c = await at(); await c.say('سني 17'); const text = await c.say('عايز اكلم موظف'); lacks(text, YOUNG); priced(text, 'a person'); assert.match(text, /للفريق/u, 'a person is still reached'); }
  console.log('✓ nobody gets the price of a job whose ad does not take them');
}

async function classicStaysAndSmallRules() {
  // Seen in the first run on production: «سنة خبرة» was asked about again, and a company was named twice.
  for (const [said, years] of [['كاشير، سنة خبرة، القاهرة', 1], ['خبرة سنة', 1], ['عندي 25 سنة وخبرة سنتين', 2], ['عندي 30 سنة ومعايا 3 سنين خبرة', 3], ['خبرة 20 سنة', 20], ['عندي 25 سنة', null], ['من غير خبرة', 0]] as const) assert.equal(hear.saidYears(said), years, said);
  assert.equal(hear.saidYears('عندي 25 سنة وخبرة سنة', true), 1); assert.equal(hear.saidYears('25 سنة', true), 25);
  for (const [titleAr, employerAr, shown] of [['مطلوب كاشير في شركة النور', 'شركة النور', 'كاشير في شركة النور'], ['عمال نظافة', 'سيتي مول', 'عمال نظافة، سيتي مول'], ['مطلوب لشركة كبرى محاسب', null, 'مطلوب لشركة كبرى محاسب']] as const) assert.equal(say.jobNameAr({ titleAr, employerAr }), shown);
  // Without a style nothing changes: the same first message gives the classic answer.
  const services = chat().services, now = cairoAt('2026-12-27', '18:00');
  const input = { kind: 'inbound', adLead: false, message: { id: 'x1', atMs: now, kind: 'text', text: 'كاشير، سنتين، القاهرة', file: null } } as never;
  const classic = await step(initialFunnelState({ nowMs: now }), input, services); assert.equal(classic.state.guided ?? null, null); assert.equal(classic.state.style, undefined);
  lacks(classic.replies.map(r => r.kind === 'text' ? r.text : '').join('\n'), 'مساء الخير 👋');
  assert.deepEqual(initialFunnelState({ nowMs: now }), JSON.parse(JSON.stringify(initialFunnelState({ nowMs: now }))));
  // The draw: the same customer always gets the same answer, and the share is the share.
  const ids = Array.from({ length: 2000 }, (_, i) => `conv_${i}`), guided = ids.filter(id => chatStyle(id, 0.5) === 'guided').length;
  assert.ok(guided > 900 && guided < 1100, `${guided} of 2000`); assert.equal(chatStyle('a', 0.5), chatStyle('a', 0.5));
  assert.ok(ids.every(id => chatStyle(id, 1) === 'guided' && chatStyle(id, 0) === 'classic')); assert.equal(chatStyle('a', undefined), undefined, 'no share set: nobody is marked');
  // The numbered reminder of the classic offer must never take a guided message for its own.
  const one = { ...job(1).found!, titleAr: 'كاشير', employerAr: null, placeAr: null };
  for (const f of [false, true]) for (const text of [say.offerAr(one, TERMS as never, f), say.plansAr(TERMS as never, f), say.priceAr(TERMS as never, f), say.methodAr(false, f), say.methodPromptAr(f), say.payAr(TERMS as never, 'trial', METHODS[0], false, f)!, say.jobsAr([one], null, f), say.whyAr(f), say.closedAr(null, [], f), say.confirmPromptAr(f)])
    assert.equal(copy.isOfferQuestion(text), false, text);
  assert.equal(hear.saidYears('سنتين'), 2); assert.equal(hear.saidYears('عندي 25 سنة'), null); assert.equal(hear.saidAge('عندي 25 سنة'), 25); assert.equal(hear.listedYears('كاشير، سنة، القاهرة'), 1); assert.equal(hear.listedYears('كاشير، 25، القاهرة'), null);
  for (const [said, field] of [['عايزة شغل تمريض من غير خبرة في القليوبية', 'تمريض'], ['مدرسة رياض اطفال، سنتين، طنطا', 'مدرسة رياض اطفال'], ['حلاق ٣ سنين اسكندرية', 'حلاق']] as const) assert.equal(hear.closedField(said), field);
  for (const said of ['لسه مشتغلتش', 'ما اشتغلتش قبل كده', 'مشتغلتش خالص', 'انا لسه ماشتغلتش', 'عمري ما اشتغلت']) assert.ok(hear.neverWorked(said), said);
  for (const said of ['ما اشتغلتش غير في محل هدوم', 'لسه مشتغلتش بس اتدربت في صيدلية', 'اشتغلت كاشير', 'كاشير']) assert.ok(!hear.neverWorked(said), said);
  assert.equal(say.firstNameAr('عبد الرحمن علي'), 'عبد الرحمن'); has(cvTextAr({ jobs: [] }, 'كاشير'), 'لسه مشتغلش');
  console.log('✓ the classic conversation, the draw, the reminder guard and the short answers');
}

(async () => {
  for (const suite of [approvedTexts, beforeTheJobs, theJobs, beforeItArrived, theFirstEvening, theOffer, theQuestions, noAnswers, leaving, nothingPromised, askedBeforeTheYes, privacyAndCompanies, aQuestionIsNoChoice, whoTheAdTakes, classicStaysAndSmallRules]) {
    try { await suite(); } catch (error) { console.error(`✗ ${suite.name}`, (error as Error).message, (error as Error).stack?.split('\n').find(line => line.includes('guided.test'))); process.exitCode = 1; }
  }
})();
