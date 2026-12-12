import './sanad-test-guard';
import assert from 'node:assert/strict';
import { checkMx, detectMoneyRequest, findEmailsInText, isEmailVerbatim, normalizeEmail, scanEmails } from '../sanad/jobs/verify';
import { jobFingerprint, normalizeCompany } from '../sanad/jobs/fingerprint';

async function main() {
  // ── Verbatim email (G2) ──
  const post = 'مطلوب محاسب بخبرة 3 سنوات. ابعت الـ CV على:‏ HR.Jobs@Acme-Eg.com‏ مع كتابة الراتب المتوقع.';
  // Bidi marks at the edges are peeled; the local part keeps its case, the domain is lower-cased.
  assert.deepEqual(findEmailsInText(post), ['HR.Jobs@acme-eg.com']);
  assert.equal(isEmailVerbatim('HR.Jobs@Acme-Eg.com', post), true, 'domain case does not matter');
  assert.equal(isEmailVerbatim('hr.jobs@acme-eg.com', post), false, 'local-part case is kept exactly');
  assert.equal(isEmailVerbatim(' <HR.Jobs@acme-eg.com> ', post), false, 'a wrapped value is not one mailbox');
  assert.equal(isEmailVerbatim('hr@acme-eg.com', post), false, 'a guessed address is refused');
  assert.equal(isEmailVerbatim('HR.Jobs@acme-eg.co', post), false, 'a prefix of the domain is refused');
  assert.equal(isEmailVerbatim(null, post), false);
  assert.equal(isEmailVerbatim('careers@acme.com', 'no email in this post'), false);
  assert.deepEqual(findEmailsInText('send to a@b.com. or c@d.org, thanks'), ['a@b.com', 'c@d.org'], 'trailing dot dropped');
  assert.equal(normalizeEmail(' Jobs@x.com '), 'jobs@x.com', 'inbox key is lower-case');

  // Separators, wrappers and punctuation that can't change the mailbox.
  assert.deepEqual(findEmailsInText('(hr@x.com) و careers-eg.jobs@sub.x.com.eg، الايميل:ops@y.org'), ['hr@x.com', 'careers-eg.jobs@sub.x.com.eg', 'ops@y.org']);
  assert.deepEqual(findEmailsInText('ابعت على hr@example.com... وشكرا'), ['hr@example.com'], 'trailing ellipsis is punctuation');
  assert.deepEqual(findEmailsInText('CV to hr@example.com..'), ['hr@example.com']);
  assert.deepEqual(findEmailsInText('mailto:hr@example.com <ops@example.com>'), ['hr@example.com', 'ops@example.com']);
  assert.deepEqual(findEmailsInText('"hr@x.com" «jobs@x.com» *cv@x.com*. ‏a@x.com‏'), ['hr@x.com', 'jobs@x.com', 'cv@x.com', 'a@x.com']);
  assert.deepEqual(findEmailsInText('+hr@example.com and hr@example.xn--p1ai'), ['+hr@example.com', 'hr@example.xn--p1ai']);
  assert.deepEqual(findEmailsInText('HR@example.com hr@example.com'), ['HR@example.com', 'hr@example.com'], 'different local case = two candidates');
  assert.deepEqual(findEmailsInText('follow @cveeez or email me@'), [], 'handles are not addresses');
  assert.deepEqual(scanEmails('follow @cveeez and @hr_team').malformed, [], 'a handle is not reported as malformed');
  assert.deepEqual(findEmailsInText('hr@example.XN--P1AI'), ['hr@example.xn--p1ai'], 'domain case ignored, incl. punycode');
  assert.deepEqual(findEmailsInText('﻿hr@x.com﻿ jobs@x.com ops@x.com'), ['hr@x.com', 'jobs@x.com', 'ops@x.com'], 'edge BOM peeled; NBSP is a word boundary');
  assert.deepEqual(findEmailsInText('(hr@x.com, ops@x.com) ✉️cv@x.com jobs@x.com… “a@x.com”'), ['hr@x.com', 'ops@x.com', 'cv@x.com', 'jobs@x.com', 'a@x.com'], 'edge punctuation and emoji peeled');
  assert.deepEqual(findEmailsInText('Email: careers@x.com; hr@x.com'), ['careers@x.com', 'hr@x.com']);
  // One quote-before-@ anywhere makes the whole post yield nothing (quoted-local syntax).
  assert.deepEqual(scanEmails('Apply: hr@x.com — note "x"@y.com').emails, []);

  // Every one of these must yield NO address (and be reported as malformed), never a shorter
  // or rewritten mailbox. Reviews R1, V1 and round 6.
  const MUST_REJECT = [
    'jobs!hr@example.com', 'a@b.com@c.org', 'hr@x.com.eg123', 'a..b@x.com',
    'hr@example.com..evil.org', 'hr@example.com...evil', 'hr@example.com.-x',
    'ｈｒ＠example.com', 'ℌr@example.com', 'hr@example.com​.evil.org', 'h​r@example.com',
    'h⁠r@example.com', 'joséhr@example.com', 'hr@x.com.рф', 'hr@x.coḿ',
    'hr@example.com%evil.org', 'hr@example.com+evil.org', 'hr@example.com/path', 'https://x.com/hr@y.com',
    '"hr@example.com"@evil.org', 'hr.@example.com', 'hr@example-.com', 'hr@-example.com',
    'الإيميلhr@x.com', '"hr"@example.com', 'x'.repeat(65) + '@example.com', 'hr@example.' + 'a'.repeat(25),
    // Round 7:
    'jobs|hr@example.com', 'jobs{hr@example.com', 'h﻿r@example.com', 'hr@example.com﻿.evil.org',
    '"prefix hr@example.com @"@evil.org', 'hr@example.xn--p1ai-', '_hr@example.com_', 'jobs،hr@example.com',
    'a@', 'me@',
    // Round 8 (quoted local parts and RFC comments):
    'hr@example.com"foo"@evil.org', '"prefix hr@example.com \\""@evil.org', '"prefix hr@example.com " @evil.org',
    'hr@example.com(note).evil.org', 'first.(note)last@example.com', 'hr@example.com✉️',
    // Round 9 (last round; the owner closed the rare-format review on 2026-11-21):
    '.recruit@example.com', 'hr@example.com( note ).evil.org', 'hr@example.com(,).evil.org',
    '"hr@example.com" () @evil.org', 'hr@[careers@example.com]',
  ];
  for (const t of MUST_REJECT) {
    const s = scanEmails(`apply: ${t} now`);
    assert.deepEqual(s.emails, [], `no address from ${JSON.stringify(t)}`);
    assert.equal(s.malformed.length, 1, `reported as malformed: ${JSON.stringify(t)}`);
    assert.equal(isEmailVerbatim('hr@example.com', t), false);
  }
  console.log(`✓ apply email: whole token, strict mailbox, ${MUST_REJECT.length} salvage attacks rejected`);

  // ── MX (never throws) ──
  const at = () => new Date('2026-11-20T08:00:00Z');
  assert.deepEqual(
    await checkMx('acme.com', { resolveMx: async () => [{ exchange: 'MX1.Acme.com.', priority: 10 }], now: at }),
    { ok: true, reason: 'ok', hosts: ['mx1.acme.com'], checkedAt: '2026-11-20T08:00:00.000Z' },
  );
  assert.equal((await checkMx('x.com', { resolveMx: async () => [], now: at })).reason, 'no_mx');
  assert.equal((await checkMx('x.com', { resolveMx: async () => [{ exchange: '', priority: 0 }] })).reason, 'null_mx');
  const nx = Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
  assert.equal((await checkMx('nope.invalid', { resolveMx: async () => { throw nx; } })).reason, 'nxdomain');
  const nodata = Object.assign(new Error('nodata'), { code: 'ENODATA' });
  assert.equal((await checkMx('x.com', { resolveMx: async () => { throw nodata; } })).reason, 'no_mx');
  assert.equal((await checkMx('x.com', { resolveMx: async () => { throw new Error('boom'); } })).reason, 'error');
  const slow = await checkMx('slow.com', { resolveMx: () => new Promise(() => {}), timeoutMs: 30 });
  assert.equal(slow.ok, false);
  assert.equal(slow.reason, 'timeout');
  console.log('✓ MX: ok / no_mx / null_mx / nxdomain / timeout / error, never throws');

  // ── Money requests (G8) ──
  const yes = [
    'مطلوب مندوبين، رسوم التسجيل 500 جنيه تدفع عند المقابلة',
    'برجاء تحويل مبلغ التأمين على فودافون كاش قبل الانترفيو',
    'لازم تدفع مصاريف الملف 200ج',
    'Registration fee of 300 EGP is required before the interview.',
    'Candidates must pay a refundable deposit.',
    'ادفع الاشتراك عن طريق انستاباي',
    // Review W4: an unrelated earlier negation must not cancel the fee phrase.
    'No experience. Pay a fee of 300 EGP.',
    'No experience needed Registration fee 300 EGP',
    'بدون خبرة، لازم تدفع رسوم ملف 200ج',
    'لا يشترط خبرة. رسوم التسجيل 300 جنيه',
    'مش لازم خبرة - مطلوب سداد رسوم التدريب',
    // Review P3: an amount without the word "fee".
    'Candidates must pay EGP 300 before the interview. Send your CV to careers@acme.com.',
    'You will pay 500 EGP for the training kit.',
    'مطلوب دفع 500 جنيه قبل المقابلة',
    'رسوم 300 جنيه تدفع عند الاستلام',
    'Pay EGP 300 before your interview. Send your CV to careers@acme.com.',
    // S-39: applicant payments through Fawry, not a bare business name.
    'ادفع عن طريق فوري عشان تقدم',
    'حوّل على فوري قبل المقابلة',
    'تدفع عن طريق Fawry قبل المقابلة',
    'مطلوب تحويل على Fawry عشان تقدم',
    'رسوم عن طريق فوري',
    'رسوم عبر Fawry',
    // S-39: commissions paid by applicants, including advances before hiring.
    'تدفع عمولة للمكتب عند التقديم',
    'ادفع عمولة للمكتب',
    'هتدفع عمولة للمكتب',
    'مطلوب دفع عمولة للمكتب',
    'لازم تدفع عمولة للمكتب',
    'يدفع المتقدم عمولة للمكتب',
    'عمولة مقدم قبل بدء الشغل',
    'عمولة قبل التعيين',
    'عمولة 500 جنيه قبل التعيين',
    'عمولة يدفعها المتقدم',
    'عمولة مع رسوم تسجيل',
    // Existing local negation: unrelated earlier negations do not cancel these requests.
    'بدون خبرة، حوّل على فوري قبل المقابلة',
    'التقديم مجاني للمحاسبين. لازم تدفع عمولة للمكتب لباقي الوظائف',
    // VER-2: course/training costs and applicant equipment/uniform purchases.
    'Course fee required before joining.',
    'You must pay the training cost before joining.',
    'Pay your course costs before starting.',
    'Purchase your own equipment before joining.',
    'Applicants must buy a starter kit.',
    'You are required to purchase a laptop.',
    'Buy the uniform before starting.',
    'رسوم الكورس مطلوبة قبل الشغل',
    'ادفع تكلفة الدورة قبل التعيين',
    'بدون خبرة تدفع تكلفة الدورة قبل التعيين',
    'لا تدفع تكلفة الدورة؛ ادفع ثمن اليونيفورم قبل التعيين',
    'لا تدفع تكلفة الدورة لكن تدفع ثمن اليونيفورم قبل التعيين',
    'ثمن اليونيفورم 500 جنيه',
    'سعر الطقم 300 جنيه',
    'مطلوب شراء الكيت قبل الشغل',
    'عليك شراء جهاز قبل التعيين',
    'لازم تشتري موبايل وشريحة قبل الشغل',
    // VER-3: negation cannot escape the coordinated fee phrase or its clause.
    'No registration fee; training fees required.',
    'No registration or training experience needed course fees required.',
    'بدون رسوم تسجيل أو تدريب؛ مطلوب شراء جهاز',
    // VER-4: actual applicant transfers through InstaPay still count.
    'Applicants must transfer a payment through InstaPay before joining.',
    'Please send money via InstaPay before the interview.',
    'حوّل على انستاباي قبل المقابلة',
    'مطلوب تحويل على انستا باي عشان تقدم',
  ];
  for (const t of yes) assert.equal(detectMoneyRequest(t).found, true, `should flag: ${t}`);
  const no = [
    'مطلوب محاسب، التقديم مجاني تمامًا ولا توجد أي رسوم تقديم',
    'متابعة الرسوم الجمركية وتسوية الحسابات البنكية',
    'Reconcile bank deposits and supplier payments.',
    'No application fees. Send your CV to hr@acme.com',
    'مهندس مدني، بدون رسوم تسجيل',
    'There is no registration fee.',
    'Registration fee is not required.',
    'free of registration fees',
    'التقديم من غير رسوم تسجيل',
    'The company will pay a competitive salary.',
    'راتب حول 5000 جنيه شهريا',
    'مرتب حول 7000 جنيه',
    'المرتب حول 7000 جنيه على حسب الخبرة',
    'الراتب حول 6000 جنيه',
    'أجر حول 5000 جنيه',
    'يبدأ من حول 5000 جنيه إلى 7000 جنيه',
    'نطاق الأجر حول 5000 جنيه إلى 7000 جنيه',
    'راتب حوالي 5000 جنيه شهريا',
    'مرتب حوالي 7000 جنيه',
    'حوالي 5000 جنيه',
    'متابعة التحويلات البنكية وسداد الموردين',
    'Process supplier payments of EGP 2M monthly.',
    // Review Q1: the employer paying salary is not a fee.
    'We pay EGP 15000 per month. Send your CV to careers@acme.com.',
    'Competitive pay levels and medical insurance.',
    'الشركة تدفع 15000 جنيه شهريا + تأمينات',
    'يدفع راتب 12000 جنيه',
    'يتم دفع 15000 جنيه كراتب شهري',
    // S-39: Fawry business experience, commission income and accounting duties stay valid.
    'مطلوب محاسب عنده خبرة في فوري',
    'Experience at Fawry is preferred.',
    'مرتب + عمولة',
    'عمولة على المبيعات',
    'Sales role, commission based.',
    'الشركة تدفع عمولة على المبيعات للمندوبين',
    // S-39 review: the employer paying commission is not an applicant money request.
    'تدفع الشركة عمولة على المبيعات للمندوبين',
    'تدفع الشركة عمولة',
    'ندفع عمولة',
    'بندفع عمولة',
    'الشركة بتدفع عمولة',
    'عمولة للمندوبين',
    'تدفع عمولة للمندوبين',
    'تدفع عمولة على المبيعات',
    'متابعة الرسوم وتحصيل العمولات',
    'متابعة الرسوم والودائع البنكية',
    // Attached negations continue to cancel the matched request.
    'لا تحوّل على فوري',
    'بدون رسوم عبر فوري',
    'بدون عمولة قبل التعيين',
    'لا تدفع عمولة للمكتب',
    // VER-2: attached negation, employer-funded equipment and ordinary duties.
    'No course fee.',
    'Course fee is not required.',
    'Do not pay the training cost.',
    'Do not pay your course costs.',
    'Do not purchase your own equipment before joining.',
    'Purchase your own equipment is not required.',
    'بدون رسوم الكورس',
    'لا تدفع تكلفة الدورة',
    'لا تدفع ثمن اليونيفورم',
    'لا تدفع سعر الطقم',
    'بدون ثمن اليونيفورم',
    'بدون سعر الطقم',
    'غير مطلوب شراء الكيت قبل الشغل',
    'لا تشتري موبايل أو شريحة قبل الشغل',
    'The company provides all equipment and uniforms.',
    'We purchase equipment and laptops for new hires.',
    'The company will pay the equipment cost.',
    'We pay the training cost for new hires.',
    'Purchase equipment and uniforms for the office as part of procurement duties.',
    'الشركة بتوفر المعدات والزي على حسابها',
    'الشركة بتتحمل ثمن الزي',
    'تكلفة التدريب على حساب الشركة',
    'مسؤول عن شراء المعدات ومتابعة الموردين',
    // VER-3: only tightly coordinated fee nouns inherit the negation.
    'No registration or training fees.',
    'No registration fee or training fees.',
    'Without application and course fees.',
    'بدون رسوم تسجيل أو تدريب',
    'بدون رسوم تسجيل أو رسوم تدريب',
    // VER-4: salary methods, accounting duties and negated requests are valid.
    'Salary paid through InstaPay.',
    'الراتب بيتحول عن طريق انستاباي',
    'Reconcile InstaPay payments and bank deposits.',
    'We transfer payment through InstaPay to suppliers.',
    'متابعة تحويلات انستا باي وتسوية الحسابات',
    'لا تحوّل على انستاباي',
    'Do not transfer a payment through InstaPay.',
  ];
  for (const text of ['ابعت 500 جنيه على الرقم ده', 'مطلوب تحويل 500 جنيه',
    'حول 500 جنيه رسوم', 'ابعت مبلغ 300 جنيه', 'حول 500 جنيه على الرقم ده',
    'عمولة شهر من المرتب', 'تأمين مسترد اسمي', 'هتدفع تمن اليونيفورم']) {
    assert.equal(detectMoneyRequest(text).found, true, text);
    assert.equal(detectMoneyRequest('بدون ' + text).found, false, 'attached negation: ' + text);
  }
  for (const text of ['الشركة بتتحمل تمن اليونيفورم', 'تمن اليونيفورم على حساب الشركة',
    'مرتب وعمولة على المبيعات', 'تدفع الشركة عمولة على المبيعات', 'الشركة بتدفع عمولة شهر من المرتب',
    'لا تدفع تأمين مسترد', 'لا تدفع عمولة شهر من المرتب']) {
    assert.equal(detectMoneyRequest(text).found, false, text);
  }
  for (const t of no) assert.equal(detectMoneyRequest(t).found, false, `should NOT flag: ${t}`);
  console.log('✓ money requests flagged; duties and "no fees" are not');

  // ── Fingerprint ──
  const base = { employer: 'شركة المراعي', confidential: false, role: 'محاسب عام', city: 'القاهرة', applyEmail: 'hr@almarai.com', rawText: 'x' };
  assert.equal(jobFingerprint(base), jobFingerprint({ ...base, employer: 'المراعي ش م م', applyEmail: 'other@x.com', rawText: 'y' }), 'employer noise + article ignored');
  assert.notEqual(jobFingerprint(base), jobFingerprint({ ...base, city: 'الجيزة' }), 'different city = different job');
  assert.notEqual(jobFingerprint(base), jobFingerprint({ ...base, role: 'محاسب تكاليف' }));
  // Audit fix: the same confidential post pasted twice must merge.
  const conf = { employer: null, confidential: true, role: 'Senior Accountant', city: 'Cairo', applyEmail: 'Jobs@Hidden.com', rawText: 'paste 1' };
  assert.equal(jobFingerprint(conf), jobFingerprint({ ...conf, applyEmail: 'jobs@hidden.com', rawText: 'paste 2 with typos' }), 'confidential re-paste merges');
  assert.notEqual(jobFingerprint(conf), jobFingerprint({ ...conf, applyEmail: 'jobs@other.com' }), 'different inbox = different job');
  assert.equal(jobFingerprint({ ...conf, employer: 'شركة كبرى', confidential: false }), jobFingerprint(conf), 'confidential-looking employer counts as confidential');
  const bare = { employer: null, confidential: true, role: 'x', city: null, applyEmail: null, rawText: 'نفس النص' };
  assert.equal(jobFingerprint(bare), jobFingerprint({ ...bare, rawText: '  نفس   النص ' }), 'exact re-paste merges even with no email');
  assert.deepEqual(normalizeCompany('Confidential'), { key: null, confidential: true });
  assert.deepEqual(normalizeCompany('Acme Group LLC'), { key: 'acme', confidential: false });
  console.log('✓ fingerprint merges re-pastes, incl. confidential ones (audit E8)');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
