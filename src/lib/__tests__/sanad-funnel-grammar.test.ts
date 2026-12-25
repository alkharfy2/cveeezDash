import './sanad-test-guard';
import assert from 'node:assert/strict';
import { addIntentOnly, addSectionHint, failedAddSectionHint, cardReply, collectDone, controlConfirmationReply, controlMention, cvEditRequest, erasureAnswer, isAcknowledgement, isCourtesy, isErasureRequest, isStopRequest, looksLikeJobPost, consentClarification, menuChoice, paywallIntent, privacyRequest, routingIntent, yesNo } from '../sanad/funnel/grammar';
import { isOptOutMessage } from '../whatsapp/opt-out';
import { masterAddGuideAr } from '../sanad/funnel/copy';
import { leaveMasterEditing, stripExperienceReorder, subscriptionStatusQuestion, menuLabelChoice } from '../sanad/funnel/grammar';
import { parseApplyConsent } from '../sanad/funnel/onboarding';
import { suggestionReply, masterReply, autopilotCancel, autopilotReply, autopilotStart, autopilotStop, bounceReport, digestSelection, gmailDisconnectRequest, kitSubmission, outcomeReport, nextStepsRequest, paymentClaim, jobsWhenQuestion } from '../sanad/funnel/grammar';
import { accuses, freeServiceQuestion, refusesSharing, searchesAlone, wantsMoneyBack } from '../sanad/funnel/grammar';
import { comesBack, confirmsControl, translationRequest, analysisQuestion, asksHiringGuarantee, claimsPaid, claimedAmount, dataQuestion, namesFile, namesReceipt, nobodyAnswered, noReceipt, refusesAnalysis } from '../sanad/funnel/grammar';
for (const q of ['ترجم بالعربي', 'ترجم اللي بالانجليزي', 'مش بالانجليزي ياريت عربي']) assert.equal(translationRequest(q), true, q);
for (const q of ['عايز CV عربي', 'كمل', 'محاسب من الجيزة', 'ترجم السيرة بالعربي', 'ترجم الcv', 'مدرس عربي']) assert.equal(translationRequest(q), false, q);
for (const q of ['يعني ايه تحلل بياناتي ؟', 'ليه تحللوا الcv']) assert.equal(analysisQuestion(q), true, q);
for (const q of ['تحليل', 'موافق على التحليل', 'محلل مالي', 'اي تحليل']) assert.equal(analysisQuestion(q), false, q);
// Campaign 2026-12-22 (Norhan): a fee question with words around it; job details that only name fees are not one.
for (const q of ['معلش فى اى رسوم هتتقدم', 'في رسوم؟', 'هل في اي مصاريف', 'فيه رسوم؟', 'اي رسوم', 'هل في رسوم']) assert.equal(freeServiceQuestion(q), true, q);
for (const q of ['خبرة في رسوم الجمارك ٥ سنين', 'محاسب مصاريف في القاهرة', 'رسوم', 'السلام عليكم', 'فيه رسوم على التقديم في الوظيفه دي', 'في مصاريف انتقالات']) assert.equal(freeServiceQuestion(q), false, q);

const words = (s: string): string[] => s.split(' · ');
for (const text of ['ضيف الإيميل والرقم ورتّب الخبرة من الأحدث', 'ضيف بيانات التواصل', 'ضيف البريد', 'ضيف رقمي', 'ضيف التليفون', 'ضيف phone', 'ضيف email والخبرة']) {
  assert.equal(addIntentOnly(text), 'contact', text);
}
for (const text of ['سيبه كده', 'سيب الـCV كده', 'خليه زي ما هو', 'تمام كده', 'كده تمام', 'مش عايز أعدل', 'لا خلاص', 'خلاص كده', 'مفيش تعديل', '1', 'موافق']) assert.deepEqual(leaveMasterEditing(text), { jobs: false }, text);
assert.deepEqual(leaveMasterEditing('طب سيب الـCV كده، هتبعت الوظايف امتى؟'), { jobs: true });
assert.equal(leaveMasterEditing('مش عايز أعدل ❌'), null);
assert.deepEqual(stripExperienceReorder('رتّب الخبرة من الأحدث'), { rest: '', reordered: true });
assert.deepEqual(stripExperienceReorder('خلّي الشغل الحالي الأول'), { rest: '', reordered: true });
assert.deepEqual(stripExperienceReorder('ورتب الخبرات من الاحدث'), { rest: '', reordered: true });
assert.deepEqual(stripExperienceReorder('ضيف الايميل ورتب الخبرات الأحدث'), { rest: 'ضيف الايميل', reordered: true });
assert.equal(stripExperienceReorder('غير المسمى في شركة النيل').reordered, false);
for (const text of ['اشتركت ولا لسه', 'كده اشتركت؟', 'اتفعل؟', 'الاشتراك اتفعل؟', 'انا مشترك؟', 'يعني كده أنا اشتركت ولا لسه؟ أدفع إزاي؟']) {
  assert(subscriptionStatusQuestion(text)); assert.equal(paywallIntent(text), 'status', text);
}
assert.equal(menuLabelChoice('اسبوعين او شهر', [['فورا'], ['خلال أسبوعين'], ['خلال شهر']]), null);
assert.equal(menuLabelChoice('مش القاهرة الكبرى', [['أي مكان في القاهرة الكبرى'], ['محافظتي بس']]), null);
function variants(s: string): string[] {
  return [s, s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي'),
    s.replace(/ا/g, 'أ').replace(/ي/g, 'ى').replace(/ه/g, 'ة').replace(/ش/g, 'شَـ')];
}
function check<T>(fn: (text: string) => T, cases: string, expected: T, phrase = false): void {
  for (const entry of words(cases)) for (const text of variants(entry)) {
    assert.equal(fn(text), expected, text);
    if (phrase) assert.equal(fn(`لو سمحت ${text} يا فندم`), expected, text);
  }
}

for (const section of ['نشاط', 'أنشطة', 'عضوية', 'عضويات', 'تطوع', 'سفير', 'ambassador', 'membership', 'volunteer']) {
  assert.equal(addSectionHint(`add ${section}`), 'activity', section);
  assert.equal(addIntentOnly(`ضيف ${section}`), 'activity', section);
  assert(cvEditRequest(`ضيف ${section}`), section);
}
assert(masterAddGuideAr('activity').includes('اسم النشاط أو العضوية'));
check(nextStepsRequest, 'ايه اللي هيحصل · اعمل ايه · المفروض اعمل ايه · مساعدة · ازاي بيشتغل · الخطوة الجاية', true, true);
check(jobsWhenQuestion, 'امتى هتبعتلي الوظايف · الوظايف هتوصل امتى · فين الوظايف · لسه مفيش وظايف · مبعتليش وظايف ليه · هتبدأ تقدملي امتى · القايمة بتيجي امتى · امتى هبدأ استلم شغل · الوظائف إمتى · القائمة بتيجي امتي · هتبعت امتى · ما بعتليش وظائف ليه', true, true);
for (const question of ['امتى هتبعتلي الوظايف', 'الوظائف هتوصل امتي', 'فين الوظايف', 'لسه مفيش وظايف',
  'مبعتليش وظايف ليه', 'هتبدأ تقدملي امتى', 'القائمة بتيجي إمتى', 'امتى هبدأ استلم شغل']) {
  assert(jobsWhenQuestion(`${question}؟`), question);
  assert(jobsWhenQuestion(`${question}?`), question);
}
for (const other of ['1 3', '١ ٣', 'تمام', 'لا', 'الاتنين', 'كله', 'وقف', 'STOP', 'امسح بياناتي',
  'اربط الإيميل', 'افصل الإيميل', 'ازاي اربط جيميل', 'عدل السي في', 'عدل الوظايف امتى', 'ضيف خبرة شغل',
  'امتى هتعدل السي في', 'دفعت', 'حولت الفلوس خلاص', 'دفعت امتى هتبعتلي الوظايف',
  'امتى هتبعتلي الوظايف واربط الإيميل', 'امتى هتبعتلي الوظايف وقف', 'امتى هتبعتلي الوظايف امسح بياناتي',
  'وظايف', 'امتى', 'في شغل', 'خبرتي محاسب وعايز اعرف الوظايف هتوصل امتى']) {
  assert.equal(jobsWhenQuestion(other), false, other);
}
const postWithSchedule = 'مطلوب محاسب خبرة خمس سنوات للعمل في القاهرة وإجادة Excel، للتقديم ابعت CV على jobs@example.test. امتى هتبعتلي الوظايف؟';
assert(looksLikeJobPost(postWithSchedule));
assert.equal(jobsWhenQuestion(postWithSchedule), false);
assert(nextStepsRequest('في حاجة تانية المفروض اعملها ولا دلوقتي ايه اللي هيحصل ؟'));
for (const claim of ['دفعت', 'حوّلت', 'حولتلكم', 'دفعت لو سمحت', 'انا دفعت', 'تم التحويل']) {
  assert(paymentClaim(claim), claim); assert.equal(paywallIntent(claim), 'payment');
}
for (const other of ['ازاي ادفع', 'لسه مدفعتش', 'مش حولت', 'دفعت ❌', 'مطلوب محاسب']) assert(!paymentClaim(other), other);
// E2E Dec-4 (38 → 99): natural payment statements re-sent the whole price list instead of asking for the receipt.
for (const claim of ['حولت الفلوس على انستاباي دلوقتي', 'حوّلت 990 جنيه فودافون كاش', 'بعتلكم الفلوس خلاص', 'تم الدفع يا فندم',
  'دفعتها انستاباي', 'انا حولت المبلغ على حسابكم', 'خلصت التحويل', 'حوّلت 900 جنيه، رقم العملية 1234', 'حولت ٩٠٠ج رقم العملية ١٢٣٤', 'دفعت 250جنيه', 'تم الدفع 900 EGP', 'تم التحويل 250 رقم العملية: ٥٥٥١٢', 'دفعت 900 ref: 123456']) assert(paymentClaim(claim), claim);
for (const other of ['هحول الفلوس دلوقتي', 'لو حولت الفلوس هيتفعل امتى', 'حولت الفلوس؟', 'بعت الـ CV', 'بعتلك', 'مش هحول',
  'حولت الفلوس بس لسه موصلش رد', 'لسه محولتش الفلوس']) assert(!paymentClaim(other), other);
const postWithPayment = 'مطلوب محاسب للعمل بالقاهرة بخبرة ثلاث سنوات وإجادة Excel. للتقديم ارسل CV إلى hr@synthetic.test بدون رسوم أو ايصال. الخطوة الجاية مقابلة';
for (const text of [postWithPayment, 'محاسب خبرة في الإدارة المالية ودفعت رسوم الدراسة وبشتغل على Excel. '.repeat(6)]) {
  assert(!paymentClaim(text)); assert(!nextStepsRequest(text));
}
assert(looksLikeJobPost(postWithPayment));
assert.equal(paywallIntent(postWithPayment), 'payment', 'active V4 checks payment words inside a job post');
assert.equal(paywallIntent(postWithPayment.repeat(3) + ' فيزا'), 'payment', 'active V4 has no text-length or job-post exclusion');

async function main(): Promise<void> {
  for (const marker of ['👎', '❌', '✖', '✖️', '🚫', '⛔', '🙅', '👎🏽', '🙅🏿‍♀️']) {
    for (const text of [`1 ${marker}`, `${marker} 1`, `كله ${marker}`]) assert.equal(digestSelection(text), null, text);
    assert.equal(autopilotCancel(`الغي 1 ${marker}`), null);
    assert.equal(outcomeReport(`انترفيو 1 ${marker}`), null);
    assert.equal(outcomeReport(`اه 1 ${marker}`), null);
  }
  for (const emoji of ['👍', '✅', '🙏', '👍🏽', '…']) assert.deepEqual(digestSelection(`1 3 ${emoji}`), { kind: 'numbers', numbers: [1, 3] });
  console.log('negative emoji never approve cancel or record numbered outcomes');

  for (const mark of ['\u200B', '\u200C', '\u200D', '\u200E', '\u200F', '\u061C', '\uFEFF', '\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069']) {
    assert.deepEqual(digestSelection(`١${mark}`), { kind: 'numbers', numbers: [1] });
    assert.deepEqual(digestSelection(`۱!${mark}`), { kind: 'numbers', numbers: [1] });
    assert(gmailDisconnectRequest(`افصل الإيميل!${mark}`));
    assert.deepEqual(bounceReport(`الإيميل رجع ٢!${mark}`), { n: 2 });
    assert.deepEqual(autopilotCancel(`الغي ٢!${mark}`), { numbers: [2] });
    assert(autopilotStart(`شغّل التلقائي${mark}`));
    assert.equal(autopilotReply(`١${mark}`), '1');
  }
  console.log('invisible marks are removed before daily command punctuation');

  for (const t of ['١ ❎', '٢؟', '٣ ❓', '٢ 🤔', 'كله؟', '1? ✅', '❔ 1', '1 👍 ❌']) assert.equal(digestSelection(t), null, t);
  for (const suffix of [' ❌', ' 👎', '؟', '?', ' ❔', ' 🤔', ' ❎']) {
    assert.equal(suggestionReply('1' + suffix), null);
    assert.equal(suggestionReply('تمام' + suffix), null);
    assert.equal(masterReply('موافق' + suffix), null);
    assert.equal(cardReply('صح' + suffix), null);
    assert.equal(kitSubmission('قدمت 1' + suffix), null);
    assert.equal(autopilotReply('1' + suffix), null);
    assert.equal(parseApplyConsent('1' + suffix).ok, false);
  }
  for (const suffix of ['.', '!', '،', ',', '…', '👍', '👍🏿', '✅', '✔️', '✔', '👌', '🙏🏽', '❤️', '♥️']) {
    assert.deepEqual(digestSelection('2 ' + suffix), { kind: 'numbers', numbers: [2] });
    assert.equal(suggestionReply('تمام ' + suffix), 1);
  }
  for (const text of ['وقّف التلقائي.', 'بطّل التلقائي ✅', 'وقّف التلقائي!\u200F', 'وقف التلقائي 🙏🏽\u061C']) assert(autopilotStop(text), text);
  for (const text of ['شغّل التلقائي.', 'شغل التلقائي ✅', '1 👍', '1.', 'تمام', 'اه', 'موافق']) {
    assert.equal(autopilotStart(text), false, text); assert.equal(autopilotReply(text), null, text);
  }
  assert.equal(autopilotStop('وقّف التلقائي بكرة'), false);
  console.log('decorated autopilot stop keeps activation consent grammar strict');

  for (const text of ['قدّمت 1', 'قدمت ١', 'قدمت رقم ۱!\u200F']) assert.deepEqual(kitSubmission(text), { kind: 'numbers', numbers: [1] });
  assert.deepEqual(kitSubmission('قدمت ١ و ۲ ✅\u200F'), { kind: 'numbers', numbers: [1, 2] });
  assert.deepEqual(kitSubmission('قدّمت.\u200F'), { kind: 'which' });
  for (const text of ['هقدم 1', 'قدمت 0', 'قدمت كله', 'قدمت 1 👎', 'قدمت 9007199254740992']) assert.equal(kitSubmission(text), null, text);
  console.log('kit submission grammar accepts numbered reports and asks for missing numbers');

  for (const text of ['قدمت على 2', 'قدّمت ع 2', 'قدمت على رقم 2']) {
    assert.deepEqual(kitSubmission(text), { kind: 'numbers', numbers: [2] });
  }
  console.log('kit submission accepts Arabic prepositions before the application number');

  for (const [post, expected] of [
    ['مطلوب محاسب تكاليف للعمل في مصنع بالقاهرة بخبرة ثلاث سنوات وإجادة برنامج Excel. للتقديم ارسل CV إلى hr@synthetic.test', true],
    ['We are hiring a civil engineer for our Cairo office, with three years of experience. Send your CV to hr@synthetic.test', true],
    ['مطلوب مهندس مدني للعمل في القاهرة بخبرة خمس سنوات وإجادة البرامج الهندسية والعمل مع فريق تنفيذ المشروعات', true],
    ['Full-time receptionist in Cairo, two years of experience and English required. Apply at https://careers.synthetic.test', true],
    ['Accountant in Cairo with five years of experience and Excel knowledge. Details at https://careers.synthetic.test', true],
    ['أنا كنت بتكلم مع صحابي النهارده عن يومنا وروحنا مشوار طويل ورجعنا البيت متأخر وبعد كده اتفقنا نتقابل الأسبوع الجاي', false],
    ['مطلوب محاسب للتقديم hr@synthetic.test', false],
    ['requiredness and reapply are different words. We enjoyed a long day in Cairo together and went home.', false],
    ['We are hiring for a new full-time position in our Cairo office, with excellent benefits and flexible hours.', false],
  ] as const) assert.equal(looksLikeJobPost(post), expected);
  const boundary = 'مطلوب محاسب ';
  assert.equal(looksLikeJobPost(boundary.padEnd(79, 'س')), false);
  assert.equal(looksLikeJobPost(boundary.padEnd(80, 'س')), true);
  assert.equal(looksLikeJobPost(' '.repeat(100) + 'مطلوب محاسب'), false);
  check(isErasureRequest, 'امسح بياناتي · امسحوا بياناتي · امسحلي بياناتي · احذف بياناتي · احذفوا بياناتي · امسح كل بياناتي · امسح الداتا بتاعتي · delete my data · erase my data', true, true);
  assert.equal(isErasureRequest('امسح بياناتى دلوقتي'), true);
  check(isErasureRequest, 'امسح البيانات بتاعتي · امسحوا البيانات · احذف البيانات · احذفوا البيانات · امسح الداتا · امسحوا الداتا · امسح كل حاجه عني', true, true);
  for (const sentence of ['لو سمحت امسح البيانات بتاعتي من عندكم', 'ممكن امسحوا البيانات كلها', 'عايزك احذف البيانات دلوقتي',
    'لو سمحت احذفوا البيانات من النظام', 'ممكن امسح الداتا بتاعتي', 'يا ريت امسحوا الداتا كلها', 'امسح كل حاجة عني لو سمحت']) {
    assert.equal(isErasureRequest(sentence), true, sentence);
  }
  assert.equal(isErasureRequest('امسحوا البياناتهم'), false);
  assert.equal(isErasureRequest('امسح بياناتيهم'), false);
  for (const text of ['وقف', 'STOP', 'وقف التحويل', 'الغاء الاشتراك', 'ممكن إلغاء الموعد', 'مش عايز رسائل', 'stop messages please']) {
    assert.equal(isStopRequest(text), isOptOutMessage(text));
  }
  assert.equal(isStopRequest('وقف'), true); assert.equal(isStopRequest('وقف التحويل'), false);
  // G3: Sanad normalizes tatweel and alef variants without broadening STOP into sentences.
  for (const text of ['وقـــف', 'إيقاف', 'الغـاء', 'إلغــاء']) assert.equal(isStopRequest(text), true, text);
  for (const text of ['وقف التحويل', 'وقــف التحويل', 'إلغاء الموعد']) assert.equal(isStopRequest(text), false, text);
  // STOPFIX: complete commands use the shared detector; ambiguous bare words stay Sanad-only.
  for (const command of ['stop please', 'please stop', 'STOP!!! thanks', 'stop texting', 'stop texting me',
    'stop messages', 'unsubscribe please', 'مش عايز رسايل', 'متبعتليش تاني', 'لو سمحت stop please']) {
    assert.equal(isStopRequest(command), true, command);
    assert.equal(isOptOutMessage(command), true, command);
  }
  for (const command of ['بطل', 'بطلوا', 'كفاية', 'كفايه', 'من فضلك بطل 🙏']) {
    assert.equal(isStopRequest(command), true, command);
    assert.equal(isOptOutMessage(command), false, command);
  }
  for (const text of ['مش عايز رسائل تاني منكم', 'لو سمحت وقف الرسائل خلاص', 'please stop sending me this',
    'مش عايز رسـائل تاني منكم', 'إيقاف الرسـائل دلوقتي']) {
    assert.equal(isStopRequest(text), true, text);
  }
  assert.equal(isStopRequest('stop messages '.padEnd(79, 'x')), true);
  assert.equal(isStopRequest('stop messages '.padEnd(80, 'x')), false);
  assert.equal(controlMention('stop messages '.padEnd(80, 'x')), 'stop');
  for (const text of ['السيرة مكتوب فيها امسح بياناتي', 'the sample says delete my data']) {
    assert.equal(isErasureRequest(text), false, text);
    assert.equal(controlMention(text), 'erasure', text);
  }
  for (const sentence of ['بطل تعديل السي في', 'عايز ألغي التعديل', 'ممكن إلغاء الموعد', 'الغي الطلب ده',
    'the instructions say stop texting me when testing', 'السيرة مكتوب فيها امسح بياناتي']) {
    assert.equal(isStopRequest(sentence), false, sentence);
    assert.equal(isErasureRequest(sentence), false, sentence);
  }
  const pastedCv = 'محاسب خبرة خمس سنين في القاهرة وبشتغل على Excel وOdoo. '.repeat(3);
  for (const [command, kind] of [['delete my data', 'erasure'], ['امسح بياناتي', 'erasure'],
    ['مش عايز رسائل', 'stop'], ['stop messages', 'stop']] as const) {
    const long = `${pastedCv} قال العميل "${command}" في مثال من الشغل السابق.`;
    assert.equal(isErasureRequest(long), false, long);
    assert.equal(isStopRequest(long), false, long);
    assert.equal(controlMention(long), kind);
  }
  assert.equal(controlMention('امسح بياناتي'), null);
  for (const said of ['يا ريت نمسح البيانات', 'امسحوا البيانات كلها لو سمحت', 'نحذف البيانات من عندكم']) assert.ok(controlMention(said) === 'erasure' || isErasureRequest(said), said);
  for (const said of ['ادخال ومسح البيانات', 'امسح بيانات الشركة القديمة', 'امسح الخبرة الاولى', 'متمسحوش البيانات', 'بمسح البيانات القديمة وادخل الجديدة', 'مسح بيانات العملاء']) assert.equal(controlMention(said), null, said);
  for (const [said, answer] of [['1', 'yes'], ['ايوه', 'yes'], ['امسح', 'yes'], ['ايوه امسحوا كل حاجة', 'yes'], ['مش عايز اكمل امسح بياناتي', 'yes'], ['موافق', 'maybe'], ['تمام', 'maybe'], ['هو ينفع امسح بياناتي', 'maybe'],
    ['2', 'no'], ['لا', 'no'], ['نكمّل', 'no'], ['مش عايز امسح بياناتي', 'no'], ['متمسحوش حاجة', 'no'], ['القاهرة', null], ['3 سنين خبرة', null], ['امسح الخبرة الاولى', null], ['بكام', null]] as const) assert.equal(erasureAnswer(said), answer, said);
  // The privacy details name the two ways out without quoting a command, so they are understood in the customer's own words, and confirmed.
  for (const [said, kind] of [['عايز تمسحوا بياناتي', 'erasure'], ['ممكن تمسحوا كل بياناتي', 'erasure'], ['عايز اوقف الرسايل', 'stop'], ['ممكن توقفوا الرسايل دي', 'stop'],
    ['ممكن توقفوا الرسايل دي لو سمحتوا أنا لقيت شغل خلاص ومش محتاج الخدمة دلوقتي وشكرا ليكم على المساعدة', 'stop'],
    ['عايز تمسحوا بياناتي من عندكم نهائي عشان خلاص لقيت شغل ومش محتاج الخدمة ومش حابب بياناتي تفضل عندكم', 'erasure'], ['متمسحوش بياناتي', null], ['مش عايز توقفوا الرسايل', null], ['بشتغل في مسح بيانات العملاء', null], ['اتوقفت عن الشغل من سنة', null]] as const) assert.equal(controlMention(said), kind, said);
  assert.equal(controlMention('delete my data '.padEnd(79, 'x')), 'erasure');
  assert.equal(controlMention('delete my data '.padEnd(80, 'x')), 'erasure');
  assert.equal(controlMention('x'.repeat(100) + ' nonstop mydata'), null);
  for (const answer of ['1', '١', '1️⃣', 'أيوه', 'ايوا', 'اه', 'نعم', 'yes 👍']) assert.equal(controlConfirmationReply(answer), true, answer);
  for (const answer of ['تمام', 'لا', '1 لا', '1 ❌', 'مش ايوه', 'ايوه بس مش دلوقتي']) assert.equal(controlConfirmationReply(answer), false, answer);
  console.log('✓ STOPFIX: shared commands, short phrase opt-outs, erasure mentions at any length and 80-character boundary');

  check(routingIntent, 'بدور على شغل · بدور علي وظيفه · عايز شغل · عاوز شغل · محتاج شغل · محتاجه شغل · عايزه شغل · دور لي على شغل · دورلي على شغل · وظيفه · وظايف · وظائف · شغلانه · تقديم على وظايف · فرصه شغل · job · jobs · looking for a job · سند', 'job', true);
  check(routingIntent, 'شغل', 'job');
  check(routingIntent, 'اعمل cv · اعملي cv · اعملى cv · عمل cv · عايز cv · عاوز cv · عايزه cv · محتاج cv · محتاجه cv · cv جديد · تعديل cv · اعدل cv · تصميم cv · اكتب cv · اعمل سيره ذاتيه · سيره ذاتيه جديده · عايز سيره ذاتيه', 'cv', true);
  check(routingIntent, 'cv · سيره ذاتيه', 'cv');
  // F15: creation/editing requests are distinct from merely owning a CV.
  check(routingIntent, 'need a cv · need cv · i need a cv · make my cv · make a cv · write my cv · cv writing · update my cv · fix my cv · new cv · create a cv · اظبط cv · اظبطلي cv · ظبطلي cv · تظبيط cv · تعديل ال cv · اعدلي cv · اعدللي cv · عايز اظبط cv · محتاج اظبط cv', 'cv', true);
  assert.equal(routingIntent('I need a CV and I am looking for a job'), 'mixed');
  assert.equal(routingIntent('عايز أظبط CV وادور على شغل'), 'mixed');
  assert.equal(routingIntent('عندي CV وبدور على شغل'), 'job');
  check(routingIntent, 'معنديش cv · ماعنديش cv · ما عنديش cv · مش معايا cv · معييش cv · مفيش cv · معنديش سيره ذاتيه · ماعنديش سيره ذاتيه', 'no_cv', true);
  check(routingIntent, 'الاتنين · الاثنين · الاتنين مع بعض · الاتنين يا ريت', 'both');
  check(routingIntent, 'الاتنين مع بعض', 'both', true);
  check(routingIntent, 'بكام · السعر · الاسعار · سعر · تكلفه · كام السعر · how much · price', 'price', true);
  check(routingIntent, 'كام', 'price');
  for (const has of words('عندي cv · معايا cv · cv بتاعي · cv بتاعتي · ابعتلك cv · هبعت cv · ده cv · السيره الذاتيه بتاعتي')) {
    assert.equal(routingIntent(has), null, has);
    assert.equal(routingIntent(`${has} بدور على شغل`), 'job', has);
  }
  for (const text of ['عايز ابعتلك الـ CV بتاعي عشان تدورلي على شغل', 'عندي سي في وبدور على شغل']) assert.equal(routingIntent(text), 'job');
  for (const text of ['عايز اعمل cv وادور على شغل', 'عايز شغل وعايز cv']) assert.equal(routingIntent(text), 'mixed');
  assert.equal(routingIntent('عايز شغل بس معنديش cv بكام'), 'no_cv');
  assert.equal(routingIntent('الاتنين مع بعض بكام'), 'both');
  assert.equal(routingIntent('عايز cv بكام'), 'price');
  assert.equal(routingIntent('عايز السي ڤي'), 'cv');
  assert.equal(routingIntent('السلام عليكم'), null);
  assert.equal(routingIntent('myjobs'), null);
  console.log('✓ every routing entry, spelling variants, CV possession and precedence');

  for (const [n, raw] of ['١', '٢', '٣', '٤', '٥'].entries()) {
    assert.equal(menuChoice(raw), n + 1); assert.equal(menuChoice(`${n + 1}️⃣`), n + 1);
  }
  assert.equal(menuChoice('1 موافق'), 1); assert.equal(menuChoice('٢ عايز أعمل CV'), 2);
  assert.equal(menuChoice('3 خلال شهر لو سمحت'), 3);
  assert.equal(menuChoice('12'), null); assert.equal(menuChoice('1 anything'), null);
  check(yesNo, 'موافق · موافقه · اوافق · انا موافق · موافق جدا · نعم · ايوه · ايوا · اه · ايوه موافق · اه موافق · تمام موافق · ok · okay · yes · agree · i agree · 1 · 1 موافق', 'yes');
  check(yesNo, '2 · لا · لاء · لأ · مش موافق · غير موافق · لا شكرا · مش عايز · no · ارفض · رافض · 2 مش موافق', 'no');
  assert.equal(yesNo('١'), 'yes'); assert.equal(yesNo('٢'), 'no');
  assert.equal(yesNo('موافق يا فندم لو سمحت please'), 'yes');
  assert.equal(yesNo('موافق\n1'), 'yes'); assert.equal(yesNo('1\nموافق'), 'yes'); assert.equal(yesNo('مش موافق\n2'), 'no');
  assert.equal(yesNo('مش فاهم'), null); assert.equal(yesNo('ممكن توضيح اكتر'), null);
  assert.equal(yesNo('موفق'), 'yes'); assert.equal(yesNo('مش موفق'), 'no');
  assert.equal(yesNo('موافق\n2'), null); assert.equal(yesNo('1\nمش موافق'), null);
  for (const q of ['ممكن توضيح اكتر', 'تفاصيل اكثر', 'مش فاهم', 'وضحلي', 'ممكن تفاصيل']) {
    assert.equal(consentClarification(q), true, q); assert.equal(privacyRequest(q, true), false, q);
  }
  assert.equal(consentClarification('موافق'), false); assert.equal(consentClarification('مش فاهم انت بتعمل ايه بالظبط في الشغل'), false);
  assert.equal(yesNo('مش موافق بس هفكر'), null);
  check(cardReply, '1 · صح · صحيح · مظبوط · مضبوط · تمام · تمام كده · كله صح · صح كده · ايوه · ايوا · اه · نعم · yes · ok · okay · اوك · 👍', 'confirm');
  check(cardReply, '2 · عدل · تعديل · عايز اعدل · لا · لاء · لأ · غلط · مش صح · no', 'edit');
  assert.equal(cardReply('عدّل'), 'edit'); assert.equal(cardReply('خبرتي 6 سنين'), null);
  // G1: recognize the card's own numbered and keycap button labels.
  for (const text of ['1 صح', '1️⃣ صح']) assert.equal(cardReply(text), 'confirm', text);
  for (const text of ['2 عدّل', '2️⃣ عدل']) assert.equal(cardReply(text), 'edit', text);
  check(collectDone, '1 · خلاص · خلصت · بس كده · كده خلاص · تمام · done · بس', true);
  assert.equal(collectDone('١'), true); assert.equal(collectDone('لسه مخلصتش'), false);
  console.log('✓ exact menus, consent, card replies and collection completion');

  check(paywallIntent, 'دفعت · حولت · حولتلكم · بعت الفلوس · بعتت الفلوس · ازاي ادفع · ادفع ازاي · طريقه الدفع · طرق الدفع · فودافون كاش · انستاباي · انستا باي · instapay · فيزا · تحويل بنكي · رقم الدفع · الايصال · ايصال', 'payment', true);
  check(paywallIntent, 'اشترك · عايز اشترك · عاوز اشترك · عايزه اشترك · هشترك · اشتراك · ازاي اشترك · subscribe · موافق اشترك', 'subscribe', true);
  check(paywallIntent, 'بكام · السعر · الاسعار · سعر الاشتراك · كام الاشتراك · تكلفه · price · how much', 'price', true);
  check(paywallIntent, 'كام', 'price');
  check(paywallIntent, 'ازاي · بيشتغل ازاي · بتشتغل ازاي · ازاي بيشتغل · يعني ايه · ايه هو سند · ايه سند · how does it work', 'how', true);
  const courtesy = 'شكرا · شكرا جزيلا · متشكر · متشكره · تسلم · تسلمي · تسلم ايدك · ربنا يخليك · تمام · اوك · ok · حاضر · ماشي · طيب · 👍 · 🙏 · ❤️ · 👌 · ✅';
  check(isCourtesy, courtesy, true); check(paywallIntent, courtesy, 'courtesy');
  check(isAcknowledgement, 'تمام · ماشي · اوك · ok · حاضر · طيب', true);
  assert.equal(isAcknowledgement('تمام يا فندم'), true);
  for (const text of ['شكرا', 'متشكر', 'ربنا يخليك', 'مش تمام', 'طيب بس بكام', '🙏']) assert.equal(isAcknowledgement(text), false, text);
  // Campaign 2026-12-23: a thumb under the offer says «تمام»; it was asked «إيه اللي موقّفك؟».
  for (const text of ['👍', '👍🏽', '👌', '✅', '👍👍']) assert.equal(isAcknowledgement(text), true, text);
  assert.equal(paywallIntent('ازاي اشترك وادفع فودافون كاش'), 'payment');
  assert.equal(paywallIntent('اشترك بكام'), 'subscribe');
  assert.equal(isCourtesy('مش تمام'), false); assert.equal(isCourtesy('🤷'), false);
  assert.equal(paywallIntent('hello'), null);
  console.log('✓ every paywall phrase, priority and emoji courtesy');
  // Campaign 2026-12-23. Each reading with the phrases next to it that mean something else.
  const reads = (fn: (text: string) => boolean, yes: string[], no: string[]) => { for (const text of yes) assert.equal(fn(text), true, `${fn.name}: ${text}`); for (const text of no) assert.equal(fn(text), false, `${fn.name}: ${text}`); };
  for (const alone of ['محدش رد', 'محدش بيرد', 'مفيش حد رد', 'ليه محدش بيرد']) { assert.equal(paywallIntent(alone), null, alone); assert.equal(paywallIntent(alone, true), 'payment', alone); }
  reads(nobodyAnswered, ['محدش رد', 'محدش بيرد', 'محدش رد عليا', 'هو حضرتك محدش رد ليه', 'مفيش حد رد عليا', 'السلام عليكم محدش رد عليا من امبارح'],
    ['قدمت في شركات كتير ومحدش رد', 'الشركات محدش رد عليا', 'بعت الـCV ومحدش رد', 'محدش رد على الايميل', 'عملت انترفيو ومحدش رد', 'قدمت على وظايف ومحدش بيرد', 'محدش رد عليا بكام الاشتراك', 'محدش رد ازاي ادفع', 'محدش رد عايز اشترك', 'محدش رد وانا عايز شغل', 'دفعت ومحدش رد', 'محدش عارف', 'رد عليا', 'تمام', 'محدش كلمني من الشركة']);
  reads(claimsPaid, ['حولت والله', 'حولت من محل', 'انا دفعت امبارح ومحدش فعل الاشتراك', 'تم', 'بعت', 'تم التحويل', 'بعت الايصال', 'المبلغ اتحول', 'وصلتكم الفلوس ؟', 'لا انا حولت', 'بعد ما حولت محدش رد', 'لما حولت محدش رد عليا', 'انا دافع من امبارح', 'محول من ساعتين', 'لو سمحت حولت', 'حولت من رقم مراتي', 'تم الدفع ✅'],
    ['لسه محولتش', 'مدفعتش حاجة', 'مش حولت', 'انا لسه ما حولت', 'احول ازاي', 'هحول بكرة', 'هكون دفعت بكرة', 'لو حولت هتفعلوا امتى', 'اول ما حولت هبعتلك', 'حولت من كلية لكلية', 'حولت مجالي للمبيعات', 'انا دفعت 2019', 'ينفع على دفعتين', 'دفعت كورسات كتير', 'دفعت لمكتب قبل كده وطلع نصاب',
      'بعت الـCV', 'بعت بياناتي', 'تم التعيين', 'عندي دافع قوي للشغل', 'فني محولات كهرباء', 'مش عارف حولت ولا لأ', 'حاولت احول ومنفعش', 'عملت مقابلة امبارح', 'خلصت الجامعة', 'تمام', 'اه', '1', 'دفعت كام']);
  reads(noReceipt, ['مفيش ايصال', 'مش معايا ايصال', 'الايصال ضاع', 'مجاليش ايصال', 'المحل مدانيش ايصال', 'معنديش صورة للتحويل', 'ماخدتش سكرين'],
    ['لو مفيش ايصال', 'هو لازم ايصال', 'معنديش صورة شخصية', 'مفيش صورة في الاعلان', 'مفيش فلوس', 'معنديش خبرة', 'مفيش شغل', 'هبعت الايصال', 'مش معايا فلوس', 'ده الايصال', 'مفيش مشكلة هبعت الصورة', 'مش عندي واتساب', 'الصورة وصلت؟', 'مفيش حد رد', 'الايصال اهو']);
  reads(claimsPaid, ['بعت الفلوس ومحدش رد', 'بعت ليكم المبلغ من امبارح ومحدش عبرني'], ['بعت طلب اشتراك ولسه مدفعتش', 'بعت الفلوس لاخويا ولسه محولتش','ولو دفعت ٩٠٠ هشتغل امتى', 'ولو كنت دفعت', 'لو بعت الفلوس هتردوا', 'بعت عربيتي', 'مبعتش الفلوس', 'ما بعت الفلوس']);
  for (const no of ['اتلخبطت بياناتي عندكم', 'رجعولي اللي دفعته', 'رجعولي اللي أنا دفعته', 'رجعولي حقي', 'رجعولي', 'مش هينفع نكمل', 'مش عايز اكمل', 'مش هكمل', 'ولا هرجع تاني', 'مش ناوي ارجع']) assert.equal(comesBack(no), null, no);
  for (const yes of ['وقف دي بالغلط', 'لا متوقفوش', 'متوقفش', 'رجعولي الرسايل', 'رجعوني', 'انا اتلغبطت', 'اتلخبطت والله', 'كمّل', 'لا كمل', 'مش قصدي كمل', 'عايز نكمل', 'مقصدش']) assert.equal(comesBack(yes), 'resume', yes);
  for (const [said, kind] of [['ايوه امسح كل بياناتي', 'erasure'], ['نعم امسحوا بياناتي لو سمحت', 'erasure'], ['ايوه وقف', 'stop'], ['موافق امسحوها', 'erasure'], ['ايوه امسح', 'erasure'], ['ايوه وقفوا الرسايل', 'stop']] as const) assert.equal(confirmsControl(said, kind), true, said);
  for (const [said, kind] of [['تمام الغوا طلب المسح', 'erasure'], ['ايوه بس كنت بسأل عن المسح', 'erasure'], ['تمام مش مهم المسح', 'erasure'], ['ايوه امسحوا الرسالة دي', 'erasure'], ['تمام الغوا الايقاف', 'stop'], ['موافق متمسحوش', 'erasure'], ['لا امسحوها', 'erasure'], ['موافق بس مش دلوقتي امسحوها', 'erasure'], ['موافق', 'erasure'], ['ايوه وقفوا الرسايل', 'erasure'], ['ايوه امسحوها؟', 'erasure']] as const) assert.equal(confirmsControl(said, kind), false, said);
  reads(namesReceipt, ['ده إيصال تحويل ٩٠٠ جنيه', 'ايصال 250'], ['عايز ٩٠٠ جنيه', '900']);
  reads(namesReceipt, ['ده الايصال', 'صوره التحويل', 'الايصال اهو', 'ايوه ده ايصال التحويل', 'سكرين التحويل'],
    ['صورة', 'دي صورتي', 'تحويل', 'التحويل بنكي', 'فودافون كاش', 'صورة البطاقة', 'صورة شخصية', 'سكرين', 'وصل؟', 'ده الـCV', 'هو لازم ايصال', 'ازاي اطلع ايصال', 'مفيش ايصال', 'هبعت الايصال بكرة', 'طريقة الدفع', 'صورة الوظيفة']);
  assert.equal(namesReceipt('الصورة', true), true); assert.equal(namesReceipt('ابعت التحويل فين', true), false, 'where to pay'); assert.equal(namesReceipt('تحويل بنكي', true), false, 'a payment method');
  reads(namesFile, ['cv', 'ده السي في بتاعي', 'دي وظيفة', 'اعلان وظيفه', 'لا ده CV'], ['عايز cv', 'عايز وظيفة', 'وظيفة محاسب', 'اعملي cv', 'فين الوظيفة', 'شغل', 'صورة', 'تمام', 'ابعت cv فين', '1', 'ايصال']);
  reads(dataQuestion, ['بياناتي بتروح فين ومين بيشوفها', 'مين هيشوف بياناتي', 'مين اللي بيشوف الcv بتاعي', 'يعني ايه سيرفرات خارجيه', 'هي بياناتي في امان', 'بتحللوا ايه', 'ليه محتاجين بياناتي', 'البيانات دي بتروح فين', 'حد غيركم هيشوف بياناتي؟', 'خايف على بياناتي', 'هتبعتوا بياناتي لمين'],
    ['في شغل محلل بيانات؟', 'فيه وظايف ادخال بيانات من البيت؟', 'مدخل بيانات خبرة سنتين؟', 'كورس تحليل بيانات فين', 'عايز اعدل بياناتي ازاي', 'ابعت بياناتي فين', 'بياناتي صح كده؟', 'بياناتي غلط ليه', 'وصلتكم بياناتي؟', 'مين هيشوفلي شغل', 'مين بيشوف لي وظيفة', 'بيانات الدفع ايه', 'ايه البيانات المطلوبة', 'موافق تحللوا بياناتي', 'مين معايا', 'انتو مين', 'نتيجة التحليل فين', 'بكام الاشتراك']);
  reads(refusesAnalysis, ['مش عايز حد يحلل بياناتي', 'مش عايزكم تحللوا بياناتي', 'لا مش عايز حد يشوف بياناتي', 'مش موافق تحللوا بياناتي', 'بلاش تحليل', 'متحللوش بياناتي'],
    ['مش عايز شغل تحليل بيانات', 'مش عايز حد غيركم يشوف بياناتي', 'مش عايز حد يشوف بياناتي في الشركة', 'مش فاهم يعني ايه تحلل', 'مش عايز اكتب بياناتي تاني', 'موافق تحللوا', 'حلل بياناتي', 'عايزكم تحللوا بياناتي', 'مش عايز فلوس', 'مش عايز اشوف وظايف', 'مش عايز مندوب', 'هو انتو مش بتحللوا؟', 'مش عايز اشترك', 'مش موافق على السعر', 'لو مش عايز حد يحلل بياناتي؟']);
  reads(asksHiringGuarantee, ['بتضمنولي شغل؟', 'في ضمان للتعيين؟', 'ايه الضمان اني هشتغل', 'لو اشتركت هتضمنلي وظيفة', 'الشغل مضمون؟', 'ضمان شغل', 'اضمن الشغل ازاي', 'عايز ضمان للشغل', 'هو الشغل مضمون ولا لا', 'هتدورولي على شغل مضمون؟', 'ايه الضمان اني هشتغل بعد ما تدوروا', 'ايه يضمنلي اني هلاقي شغل لما تدورلي'],
    // Whether the paid work goes on is answered with a yes, never with the hiring no.
    ['انا ايه ضمن لي أن بعد ما ادفع هتكمل تدورلي علي شغل', 'ايه يضمنلي انك هتكمل تدورلي على شغل', 'مين يضمنلي بعد ما ادفع انكم هتبعتولي وظايف شغل', 'ايه الضمان انكم هتدوروا على شغل ليا بعد الدفع', 'اضمن ازاي انك هتتابع معايا لحد ما الاقي شغل', 'اضمن حقي ازاي', 'ايه الضمان انكم مش نصابين', 'عايز شغل ضمان جودة', 'مهندس ضمان جودة', 'شغل في الضمان الاجتماعي', 'فيه تأمين في الشغل؟', 'عايز شغل مضمون', 'مفيش ضمان للتعيين', 'انا عارف ان مفيش ضمان للشغل', 'في ضمان استرداد؟', 'هتشتغلوا امتى', 'عايز شغل', 'بكام الاشتراك', 'ايه الضمان', 'اضمن فلوسي ازاي', 'هشتغل ايه']);
  for (const [said, sum] of [['حولت من 10 دقايق', null], ['دفعت الساعة 11', null], ['حولت 250 يوم 22', 250], ['دفعت ٩٠٠ الساعة ١٠', 900], ['حولت 500 جنيه', 500]] as const) assert.equal(claimedAmount(said), sum, said);
  console.log('✓ paid claims, receipts, silence, privacy, refusals and guarantees next to their look-alikes');
  // Owner's test 2026-11-22: Egyptian spellings of «I don't have a CV».
  for (const text of ['مش معايه سيفي', 'مش معايه cv', 'مش معايا سي في', 'معيش CV', 'لسه معملتش سي في', "I don't have a CV", 'مفيش عندي cv']) {
    assert.equal(routingIntent(text), 'no_cv', text);
  }
  assert.equal(routingIntent('عندي cv وبدور على شغل'), 'job');
  for (const text of [
    'عاوز اعدل السيرة الذاتية بتاعتي', 'عاوز اعدل السيرة الذاتية', 'عاوز اعدل ال CV', 'عدل الـ CV',
    'محتاج اغير حاجة في السي في', 'تعديل الملف', 'أعدّل الCV', 'تغيير البيانات', 'صحّح السيرة',
    'تصحيح ملفي', 'عاوز أغيّر في السي ڤي', 'تعديل بالسي في',
  ]) {
    assert.equal(cvEditRequest(text), true, text);
  }
  for (const text of ['ممكن تعدلي السي في', 'ممكن تغيرلي حاجة في الملف']) assert.equal(cvEditRequest(text), true, text);
  const longJobWithEdit = 'مطلوب محاسب للعمل في القاهرة بخبرة خمس سنوات وإجادة Excel، برجاء إرسال السيرة الذاتية للتقديم مع إمكانية تعديل البيانات أو عدل الراتب عند المقابلة hr@synthetic.test';
  assert(longJobWithEdit.length >= 120);
  for (const text of [
    'عايز اعمل CV', 'بكام السيرة الذاتية', longJobWithEdit, 'معدل التراكمي في السيرة الذاتية',
    'مش عايز اعدل ال CV', 'تعديل ال CV ❌', 'CV', '',
  ]) {
    assert.equal(cvEditRequest(text), false, text);
  }
  console.log('✓ cvEditRequest matches short edit+CV requests and rejects creation, price, negated and long posts');
  assert.equal(cvEditRequest('تعديل'), true, 'bare edit requests need guidance');

  // B/C/D: intent-only add requests and failed-add section hints.
  for (const [text, expected] of [
    ['محتاج اضيف خبره جديده', 'experience'],
    ['عاوز أضيف خبرة', 'experience'],
    ['ممكن ضيف شغل جديد', 'experience'],
    ['عايز إضافة وظيفة تانية', 'experience'],
    ['محتاج اضيف خبره جديده في الـ CV', 'experience'],
    ['عاوز ازود كورس جديد', 'course'],
    ['اضيف دورة تدريبية', 'course'],
    ['عاوز حط شهادة جديدة', 'certification'],
    ['محتاج اضيف مهارة', 'skill'],
    ['عاوز اضيف تعليم جديد', 'education'],
    ['زود مشروع جديد', 'project'],
    ['ممكن اضيف لغة تانية', 'language'],
    ['عايز اضيف حاجة جديدة', 'generic'],
  ] as const) {
    assert.equal(addIntentOnly(text), expected, text);
  }
  for (const text of [
    'عاوز اضيف خبره اني اشتغلت مدير مصنع مكة ستور من سنة 2022 الي 2023',
    'اضيف مهارة Excel',
    'اضيف كورس PMP',
    'اضيف لغة انجليزية',
    'اضيف خبرة مدير مصنع',
    'عاوز اضيف 2 خبرة جديدة',
    'خبره جديده',
    'عاوز اضيف خبره جديده وممتازة في مجالي دلوقتي',
    'مش عاوز اضيف خبرة جديدة',
    'اضيف خبرة ❌',
    'عايز اعمل CV',
  ]) {
    assert.equal(addIntentOnly(text), null, `not-intent-only: ${text}`);
  }
  assert.equal(addSectionHint('عاوز اضيف خبره اني اشتغلت مدير مصنع مكة ستور من سنة 2022 الي 2023'), 'experience');
  assert.equal(addSectionHint('عايز اضيف كورس PMP من 2023'), 'course');
  assert.equal(addSectionHint('خبره جديده'), 'experience');
  assert.equal(addSectionHint('دوره جديده'), 'course');
  assert.equal(addSectionHint('new experience'), 'experience');
  assert.equal(addSectionHint('عاوز اضيف حاجة جديدة دلوقتي يا فندم'), 'generic');
  assert.equal(addSectionHint('غير التاريخ'), null);
  assert.equal(addSectionHint('امسح خبرة'), null);
  assert.equal(addSectionHint('Change OldCo to NewCo'), null);
  for (const text of ['عاوز اضيف كورس PMP', 'ضيف كورس ودورة PMP', 'Add a course PMP'])
    assert.equal(failedAddSectionHint(text), 'course', text);
  for (const text of ['ضيف كورس PMP وشهادة AWS', 'Add course PMP and skills Docker',
    'غير التاريخ وضيف كورس PMP', 'عدل التاريخ وضيف كورس PMP', 'احذف كورس PMP وضيف كورس Excel',
    'امسح كورس PMP وضيف كورس Excel', 'Change dates and add course PMP', 'Delete course PMP and add course Excel',
    'Replace course PMP with course Excel', 'اضيف كورس PMP وعدلي التاريخ', 'خبره جديده', 'Add PMP'])
    assert.equal(failedAddSectionHint(text), null, text);
  console.log('✓ addIntentOnly and addSectionHint classify intent-only add requests and failed adds');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
(async () => {
// Live Muse test Dec 21 (owner 1-أ): everyday Egyptian yes-words, «بس كدا», schedule/trust questions, typo'd emails.
{
  const { trustQuestion, malformedEmail } = await import('../sanad/funnel/grammar');
  for (const text of ['ماشي', 'اوك', 'اوكي', 'اوكيه', 'تمام', 'تمام كده', 'تمام كدا', 'صح', 'صح كده', 'ماشي موافق', 'اوك موافق',
    'تمام يا باشا', 'ماشي يا باشا', 'خلاص موافق', 'يلا', 'يلا بينا', 'اكيد', 'طبعا', 'ماشى', 'أوك 👍'])
    assert.equal(yesNo(text), 'yes', text);
  for (const text of ['ماشي بس مش موافق', 'تمام بس عدل الخبرة', 'تمام؟', 'ماشي ❌', 'صح كده ولا لا', 'مش تمام', 'يلا مش عايز'])
    assert.equal(yesNo(text), null, text);
  for (const text of ['بس كدا', 'كدا خلاص', 'خلاص كده', 'خلاص كدا']) assert(collectDone(text), text);
  assert(!collectDone('بس كدا ولا لسه فيه'));
  for (const text of ['الوظايف هتبعتولي امتى', 'هيبعتولي الوظايف امتى يا فندم', 'الوظائف بتيجي الساعة كام',
    'هي القايمة دي هتوصل كل يوم الساعة كام بالظبط', 'الوظايف هيوصلوا امتى ولا ايه'])
    assert(jobsWhenQuestion(text), text);
  for (const text of ['كام سنة خبرة', 'الساعة كام', 'عايز وظايف محاسبة في التجمع']) assert(!jobsWhenQuestion(text), text);
  for (const text of ['ربنا يكرمك', 'ربنا يكرمك يا باشا', 'شكرا يا باشمهندس', 'تسلم ربنا يخليك', 'شكرا جدا', 'متشكر اوي'])
    assert(isCourtesy(text), text);
  for (const text of ['يا باشا', 'شكرا بس فين الوظايف', 'ربنا يكرمك ابعتلي الوظايف']) assert(!isCourtesy(text), text);
  for (const text of ['انتو مين؟', 'ده نصب ولا ايه', 'انتو شركة حقيقية؟', 'ايه ضمان اني مش هتنصب عليا'])
    assert(trustQuestion(text), text);
  assert(!trustQuestion('مطلوب محاسب لشركة مقاولات خبرة 3 سنين، المقر التجمع، ابعت CV على jobs@example.com. انتو مين؟'));
  assert(!trustQuestion('عايز وظايف محاسبة'));
  for (const text of ['name@example,com', 'name @example.com', 'name.gmail.com', 'name@gmail', 'name@example، com'])
    assert(malformedEmail(text), text);
  for (const text of ['name@example.com', 'تخطي', 'مش عايز', '01012345678', 'Name.Surname@Example.co']) assert(!malformedEmail(text), text);
  // Audit #1/#6/#8 (Dec 21).
  for (const text of ['امسح بياناتي؟', 'امسح بياناتي ❌', 'امسح بياناتي?']) assert(!isErasureRequest(text), text);
  for (const text of ['امسح بياناتي', 'امسحوا بياناتي لو سمحت', 'امسح بياناتي 🙏']) assert(isErasureRequest(text), text);
  for (const text of ['١؟', '1؟', '1 ❌', 'ايوه؟']) assert(!controlConfirmationReply(text), text);
  for (const text of ['1', '١', 'ايوه', 'نعم']) assert(controlConfirmationReply(text), text);
  for (const text of ['مش عايز الغاء الاشتراك', 'انا مش عاوز الغاء الاشتراك خالص', 'بلاش الغاء الاشتراك', "don't stop messages"])
    { assert(!isStopRequest(text), text); assert(!isOptOutMessage(text), text); }
  for (const text of ['الغاء الاشتراك', 'عايز الغاء الاشتراك', 'مش عايز رسائل', 'وقف', 'مش عايز الرسايل دي، الغاء الاشتراك'])
    assert(isStopRequest(text), text);
  for (const text of ['1 أديت الخدمة', '1 فوراً', '1 أي مكان في القاهرة الكبرى', '1 موافق ❌']) assert.equal(masterReply(text), null, text);
  for (const text of ['1 تمام', 'موافق', '1', '1️⃣', 'تمام']) assert.equal(masterReply(text), 'confirm', text);
  for (const text of ['2', '2 عدل', 'عدل']) assert.equal(masterReply(text), 'edit', text);
  for (const text of ['1 فوراً', '1 أديت الخدمة']) assert.equal(cardReply(text), null, text);
  for (const text of ['1 صح', '1', 'صح']) assert.equal(cardReply(text), 'confirm', text);
  // Campaign 2026-12-23: real wordings, and the neighbours they must not catch.
  const G = await import('../sanad/funnel/grammar');
  const table: Array<[(t: string) => unknown, string[], string[]]> = [
    [G.humanHandoffRequest, ['اكلم موظف', 'عايز رقم موظف', 'ممكن حد يكلمني', 'ابعتولي رقم موظف', 'عايز اتكلم مع حد من الفريق'], ['كنت موظف خدمة عملاء', 'انا موظف وعايز شغل اضافي', 'خدمة عملاء', 'رقم 3 خدمة عملاء', 'الشركة هتكلمني امتى']],
    [G.asksWhereToPay, ['هو الدفع ازار', 'هو الدفع ازاى', 'الدفع بإيه'], ['دفعت امبارح', 'الدفع بعد الشغل']],
    [G.leaves, ['لا خلاص', 'مش هوافق', 'بلاش', 'خلاص مش عايز'], ['مش عايز مبيعات', 'لا خلاص؟', 'مش عايز شغل بليل', 'خلاص موافق']],
    [G.comesLater, ['هرجع اسال ابنى وارد عليكم', 'هرجعلكم', 'هبعتلك بعدين'], ['ارد عليك ازاي', 'محدش رد عليا', 'هتردوا عليا امتى', 'لو وافقت هرد عليك']],
    [G.foundWork, ['لقيت شغل الحمد لله', 'خلاص لقيت شغل'], ['لقيت شغل عندكم مناسب', 'لقيت شغل؟', 'انا ما لقيت شغل لحد دلوقتي', 'لقيت شغل ليا ولا لسه', 'اذا لقيت شغل كلمني', 'لقيت شغل وسيبته', 'لقيت وظيفه محاسب ينفع اقدم']],
    [G.paidElsewhere, ['دفعت قبل كده لمكتب توظيف وطلع نصاب', 'دفعت لمكتب واتنصب عليا'], ['دفعت ٢٥٠', 'حولت لكم المبلغ', 'دفعت ومحدش رد', 'دفعت من مكتب البريد', 'حولت من مكتب فوري اللي جنبي', 'حولت الفلوس يا نصابين']],
    [G.methodTrouble, ['معنديش فودافون كاش', 'انستا باي مش راضي يفتح'], ['معايا فودافون كاش', 'حولت فودافون كاش', 'عندي انستا باي']],
    [G.despair, ['زهقت من حياتي ومش قادر اعيش', 'نفسي اموت وارتاح', 'عايز اموت نفسي'], ['هموت من الضحك', 'مش قادر اعيش بالمرتب ده', 'اموت في الشغل ده', 'والدي متوفي', 'ياريت تاخدني معاكم', 'يارب تاخدني الشركة دي', 'ياريت تاخدني اشتغل عندكم']],
    [G.asksIfPaid, ['لو دفعت هتضمنولي شغل', 'لما ادفع هيحصل ايه'], ['لو هدفع ادفع فين', 'دفعت امبارح']],
    [(t: string) => G.earlyQuestion(t) === 'degree', ['المؤهل المطلوب ايه', 'هو الشغل كله بالمؤهلات'], ['معايا مؤهل متوسط', 'حاصل على شهادة CMA']],
    [(t: string) => G.earlyQuestion(t) === 'hours', ['مواعيد الشغل ايه', 'كام ساعة في اليوم'], ['عايز مواعيد صباحي']],
    [(t: string) => G.earlyQuestion(t) === 'office', ['مكان التقديم فين', 'اقدم فين'], ['مكان الشغل قريب', 'قدمت في كذا مكان']],
    [(t: string) => G.controlMention(t) === 'stop', ['متكلمونيش تاني', 'ما تكلمنيش تاني', 'ماتبعتوليش حاجه تاني لو سمحتم', 'ياريت متبعتوش تاني', 'مش عايزكم تكلموني تاني', 'بطلوا تبعتولي', 'كفاية رسايل'], ['متبعتليش مبيعات تاني', 'متبعتش', 'متبعتليش حاجه', 'كفاية كده تمام', 'بطلت شغل من سنة']],
    [G.trustQuestion, ['انتو مكتب توظيف؟'], ['كنت شغال في مكتب توظيف 3 سنين']],
    [(t: string) => G.earlyQuestion(t) === 'age', ['43سنه', 'سني ٦١', 'عمري ٣٩', 'لازم سن معين', 'السن 51', 'عندي ٤٥ ودبلوم', 'الحد الادنى للسن'], ['خبرة 20 سنة', 'عندي خبرة 25 سنة', '10 سنين', 'عندي 3 عيال', 'محسن', 'اشتغلت 20 سنة سواق']],
    [(t: string) => G.earlyQuestion(t) === 'hours', ['٨ساعات ف اليوم', 'من ٣الى ١١ مساء', 'شغل إضافى', 'بعد العصر'], ['من 3 سنين', 'من ساعة ما بعت']],
    [(t: string) => G.earlyQuestion(t) === 'place', ['فين الاماكن دى', 'عنوانين المكاتب دي فين'], ['فين القاعدة']],
    [G.nearMe, ['لا عايزة فى محافظتى', 'شغل يكون اقرب ليا', 'ويكون قريب من المنزل'], ['محافظة قنا', 'قريب خالص هبعتلك']],
    [G.asksIfHome, ['الشغل اون لاين ولا ايه', 'دا شغل اونلاين ؟', 'الشغل ده من البيت'], ['في شغل اونلاين', 'عايزة شغل من البيت', 'من البيت', 'الشغل ده قريب من البيت؟']],
    [G.anotherField, ['مجال تاني', 'شغل مجال تانى'], ['مجال تاني مبيعات', 'اي مجال']],
    [G.refusesInWords, ['فقلت لاء', 'لا تمام شكرا', 'خلاص بلاش اتعب حد معايا', 'لا مش موافق طبعا', 'مش موافق على بيانات'], ['مش موافق على مرتب 3000', 'لا بس عايز مبيعات', 'مش موافق؟', 'لا انا من القاهرة']],
    [G.refusesTheTool, ['مش موافق انو يعمل بالذكاء الاصطناعي', 'مش عايزه ادخل اي بيانات ليا دلوقتي'], ['مش موافق على المبيعات', 'موافق على الذكاء الاصطناعي']],
    [G.waits, ['ان شاء الله', 'منتظر', 'في انتظاركم'], ['منتظر من الصبح ومحدش رد']],
    [G.isCourtesy, ['شكرا لحضراتكم', 'شكرا جزيلا لحضرتك', 'اشكرك', 'ماشي شكرا يا سند', 'جزاك الله خير'], ['ان شاء الله', 'شكرا مش عايز']],
    [G.isGreeting, ['السلام عليكم ورحمه الله وبركاته'], ['السلام عليكم عايز شغل']],
    [G.freeServiceQuestion, ['ده مجانا', 'هي خدمة بمقابل', 'يعني ايه مجانا', 'هل دى برسوم'], ['مش عاوزه بفلوس', 'عايز شغل بفلوس حلوة']],
    [G.offersCv, ['ده السي في', 'وده ال c.v بتاعي', 'ينفع ابعت cv', 'ده سيراتى الذاتيه'], ['ده السي في عايز اعدله', 'ينفع تعملولي cv', 'السي في ده بكام']],
    [(t: string) => G.paywallIntent(t) === 'price', ['ما هي قيمه الاشتراك', 'بتاخدو كام'], ['عايزين كام سنة خبرة', 'هما عايزين كام موظف']],
  ];
  for (const [read, yes, no] of table) { for (const t of yes) assert(read(t), 'should read: ' + t); for (const t of no) assert(!read(t), 'should not read: ' + t); }
  console.log('✓ Dec-21 understanding: yes-words, done, schedule, courtesy, trust and email-typo grammar');
}
{
  for (const t of ['ماتبعتوش ملفي لشركات', 'متبعتوش بياناتي لحد', 'موافق بس ماتبعتوش رقمي لشركات', 'مش عايز بياناتي تروح لشركات', 'مش عاوزة رقمي يوصل لشركات', 'بلاش تشاركوا بياناتي مع شركات',
    'موافق من غير ما تبعتوا رقمي لشركات', 'مش موافق تشاركوا معلوماتي مع طرف تالت', 'متشاركوش الـCV مع أي شركة', 'مش عايز ملفي يظهر على الموقع', 'ماتدوش رقمي لحد']) assert(refusesSharing(t), 'refuses the sharing: ' + t);
  for (const t of ['مش عايز شركات تأمين', 'محدش من الشركات بعتلي', 'ابعتوا ملفي لشركات', 'عايز شركات محترمة', 'هو ملفي بيروح لشركات؟', 'مش عايز حد يحلل بياناتي', 'امسح بياناتي', 'وقف', 'موافق',
    'كنت شغال في شركة ومش عايز ارجع لها', 'ابعتلي رقم الشركة', 'مدخل بيانات في شركة', 'بعت الـCV لشركات كتير ومحدش رد', 'مش عارف ابعت ملف الـCV', 'الشركة مبعتتش رد على الـCV'])
    assert(!refusesSharing(t), 'is not about our sharing: ' + t);
  console.log('✓ #166: a no to the sharing only');
}
// #172: called a fraud, and «I will search by myself». A question, a fear and a story are neither.
{
  for (const t of ['مش هحتاج واحد نصاب', 'شكرا نصابين مصر', 'قلت نصابين حرمية', 'انتو نصابين', 'ده نصب', 'يا نصابين', 'كلكم نصابين وحرامية']) assert(accuses(t), 'calls us a fraud: ' + t);
  for (const t of ['ده نصب؟', 'نصب ولا ايه', 'خايف يطلع نصب', 'اتنصب عليا قبل كده', 'فيه ناس نصابين كتير', 'انتو مش نصابين', 'اهم حاجه تكون مش نصب', 'عايزه شغل بس متكونش نصب', 'المدير كان حرامي', 'ممكن تكونوا نصابين'])
    assert(!accuses(t), 'accuses nobody here: ' + t);
  for (const t of ['وانا كده كده هخش على جوجل وهبحث عن وظائف امن', 'هدوّر بنفسي', 'هدوّر لوحدي أحسن', 'هبحث على النت عن شغل']) assert(searchesAlone(t), 'searches without us: ' + t);
  for (const t of ['مش عارف ادور لوحدي', 'هدورلي على شغل', 'عايزك تدورلي', 'هدخل على جوجل اتأكد منكم', 'بدور على النت ومش لاقي شغل', 'هشوف وارد عليك', 'دورت لوحدي كتير']) assert(!searchesAlone(t), 'no such thing: ' + t);
  for (const t of ['خدتوا فلوسي يا حرامية', 'رجعولي فلوسي يا نصابين', 'فين فلوسي يا نصابين']) assert(wantsMoneyBack(t), 'money of theirs is with us: ' + t);
  for (const t of ['مش هديكم فلوسي يا نصابين', 'انتو نصابين', 'مش هدفع فلوسي']) assert(!wantsMoneyBack(t), 'nothing was paid: ' + t);
  console.log('✓ #172: called a fraud, and searching without us');
}
})().catch(err => { console.error(err); process.exitCode = 1; });
