/**
 * Unit tests for the funnel data-completeness gate.
 *
 * Run: npx tsx src/lib/__tests__/funnel-completeness.test.ts
 * (Project has no test runner configured; these are assertion-based scripts.)
 *
 * The fixtures are taken from a REAL conversation (whatsapp_conversations/
 * 201151082869, 27 Jul – 1 Aug 2026, 107 messages) — the thread that motivated
 * this whole feature. Data arrived in fragments across five days, including the
 * "معنديش" / "ما عندي كورسات" answers that the gate must treat as ANSWERED
 * rather than missing, or the AI would re-ask forever.
 */

import assert from 'node:assert';
import { checkCompleteness, answeredAsNone, collectedFactKeys } from '../funnel/completeness';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    console.error(`  ❌ ${name}`);
    console.error(`     ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}

console.log('\n── blocking gaps ──');

test('empty input blocks generation and names every missing field', () => {
  const r = checkCompleteness({});
  assert.equal(r.canGenerate, false);
  const fields = r.blocking.map((g) => g.field);
  assert.ok(fields.includes('clientName'), 'name must block');
  assert.ok(fields.includes('clientJobTitle'), 'job title must block');
  assert.ok(fields.includes('clientExperience'), 'experience/education must block');
  assert.ok(fields.includes('clientEmail'), 'contact must block');
  assert.ok(r.message && r.message.includes('1)'), 'message must be a numbered list');
});

test('name + title alone still blocks — no CV can be written from that', () => {
  const r = checkCompleteness({ clientName: 'Hoyam Greeballah', clientJobTitle: 'HR Specialist' });
  assert.equal(r.canGenerate, false);
  // This is the hallucination case: an LLM given only these two WILL invent a
  // degree and three jobs. The gate is what stops it.
  assert.ok(r.blocking.some((g) => g.field === 'clientExperience'));
});

test('fresh graduate with education but no jobs is allowed through', () => {
  const r = checkCompleteness({
    clientName: 'أحمد محمد',
    clientJobTitle: 'Junior Accountant',
    clientEducation: 'بكالوريوس تجارة - جامعة القاهرة 2024',
    clientEmail: 'ahmed@example.com',
  });
  assert.equal(r.canGenerate, true, 'education alone must satisfy the experience-OR-education rule');
});

test('experienced client with jobs but no formal education is allowed through', () => {
  const r = checkCompleteness({
    clientName: 'Tarek Amer',
    clientJobTitle: 'Sales Manager',
    clientExperience: 'Sales Manager at Mega Steel from 2019 to 2026, led a team of 12',
    clientPhone: '+201091091502',
  });
  assert.equal(r.canGenerate, true);
});

test('phone alone satisfies the contact requirement (no email needed)', () => {
  const r = checkCompleteness({
    clientName: 'Majed',
    clientJobTitle: 'Engineer',
    clientEducation: 'BSc Engineering, 2015',
    clientPhone: '201064090281',
  });
  assert.equal(r.canGenerate, true);
  assert.ok(!r.blocking.some((g) => g.field === 'clientEmail'));
});

console.log('\n── "I have none" is an ANSWER, not a gap ──');

test('"خلاص" counts as an answer — the flow TELLS the client to type it', () => {
  // ask_extras says: 'ولو مفيش اكتب "خلاص"'. Before this, that exact word was
  // treated as real content and would have been printed on the CV as an
  // achievement — we instructed the client into a bug.
  for (const v of ['خلاص', 'تمام', 'مفيش حاجة', 'ولا حاجة', 'nothing']) {
    assert.equal(answeredAsNone(v), true, `"${v}" should count as answered`);
  }
  const r = checkCompleteness({
    clientName: 'أحمد محمد',
    clientJobTitle: 'محاسب',
    clientEmail: 'a@b.com',
    clientEducation: 'تجارة 2018',
    achievements: 'خلاص',
  });
  assert.ok(!collectedFactKeys(r ? { achievements: 'خلاص' } : {}).includes('achievements'));
});

test('answeredAsNone recognises the real Arabic refusals from the live thread', () => {
  // Verbatim client replies from conversation 201151082869.
  for (const v of ['معنديش والله'.replace(' والله', ''), 'مفيش', 'لا', 'ما عندي', 'none', 'N/A']) {
    assert.equal(answeredAsNone(v), true, `"${v}" should count as answered`);
  }
  assert.equal(answeredAsNone('Very Good'), false);
  assert.equal(answeredAsNone(undefined), false);
});

test('a client who said "معنديش" for LinkedIn is not nagged about LinkedIn again', () => {
  const base = {
    clientName: 'Hoyam Greeballah Mohmoud Ahmed',
    clientJobTitle: 'Human Resources Specialist',
    clientEducation: 'جامعة الخرطوم 2011-2016 بمرتبة شرف',
    clientEmail: 'hoyamgreeballah@gmail.com',
    clientExperience: 'سوداتل 2016-2019، مدارس العلا 2025 حتى الآن',
    englishLevel: 'very good',
  };
  const withGap = checkCompleteness(base);
  assert.ok(withGap.soft.some((g) => g.field === 'clientLinkedIn'), 'unanswered LinkedIn is a soft gap');

  const answered = checkCompleteness({ ...base, clientLinkedIn: 'معنديش' });
  assert.ok(
    !answered.soft.some((g) => g.field === 'clientLinkedIn'),
    'once answered "معنديش", LinkedIn must stop being reported as a gap',
  );
});

console.log('\n── soft gaps: generate, but say what is thin ──');

test('missing experience dates is soft, not blocking', () => {
  const r = checkCompleteness({
    clientName: 'Hoyam',
    clientJobTitle: 'HR Specialist',
    clientEmail: 'h@example.com',
    // "ما بتذكر الشهر" — no year at all in the free text.
    clientExperience: 'سوداتل ثم المكتبة الإلكترونية ثم مدارس العلا',
  });
  assert.equal(r.canGenerate, true, 'undated experience must not block — it is fixable copy');
  assert.ok(r.soft.some((g) => g.field === 'experienceDates'));
});

test('a year anywhere in the free text clears the date gap', () => {
  const r = checkCompleteness({
    clientName: 'Hoyam',
    clientJobTitle: 'HR Specialist',
    clientEmail: 'h@example.com',
    clientExperience: 'سوداتل من 2016 إلى 2019',
  });
  assert.ok(!r.soft.some((g) => g.field === 'experienceDates'));
});

test('Arabic-Indic digits count as dates too', () => {
  const r = checkCompleteness({
    clientName: 'Hoyam',
    clientJobTitle: 'HR Specialist',
    clientEmail: 'h@example.com',
    // Exactly how the client typed it in the live thread.
    clientExperience: 'جامعه الخرطوم من ٢٠١١ إلى ٢٠١٦',
  });
  assert.ok(
    !r.soft.some((g) => g.field === 'experienceDates'),
    'clients type ٢٠١٦ far more often than 2016 — missing this would flag every Arabic answer',
  );
});

test('structured experience list missing a start year is flagged', () => {
  const r = checkCompleteness({
    clientName: 'X',
    clientJobTitle: 'Y',
    clientEmail: 'x@y.com',
    clientExperienceList: [
      { companyName: 'Sudatel', jobTitle: 'HR', startMonth: '', startYear: '2016', isCurrent: false },
      { companyName: 'Al-Ola Schools', jobTitle: 'Teacher', startMonth: '', startYear: '', isCurrent: true },
    ],
  });
  assert.ok(r.soft.some((g) => g.field === 'experienceDates'));
});

console.log('\n── messaging ──');

test('blocking message asks only for blocking fields, never soft ones', () => {
  const r = checkCompleteness({ clientName: 'Hoyam' });
  assert.ok(r.message);
  assert.ok(!r.message!.includes('LinkedIn'), 'must not bury the ask under optional extras');
  assert.ok(r.message!.includes('المسمى الوظيفي'));
});

test('soft-only message is framed as optional and capped at 3 asks', () => {
  const r = checkCompleteness({
    clientName: 'Hoyam',
    clientJobTitle: 'HR Specialist',
    clientEmail: 'h@example.com',
    clientEducation: 'جامعة الخرطوم 2016',
  });
  assert.equal(r.canGenerate, true);
  assert.ok(r.message!.includes('هبدأ'), 'must tell the client we are proceeding');
  // 107-message threads happen when every optional field is chased.
  assert.ok((r.message!.match(/\d\)/g) || []).length <= 3);
});

test('complete data returns no message at all', () => {
  const r = checkCompleteness({
    clientName: 'Hoyam Greeballah',
    clientJobTitle: 'HR Specialist',
    clientEmail: 'hoyamgreeballah@gmail.com',
    clientEducation: 'جامعة الخرطوم 2011-2016',
    clientExperience: 'سوداتل 2016-2019',
    clientSkills: 'Excel, HRIS, Recruitment',
    englishLevel: 'Very Good',
    clientLinkedIn: 'linkedin.com/in/hoyam',
    achievements: 'خفضت وقت التوظيف 30%',
    clientCountry: 'السودان',
  });
  assert.equal(r.canGenerate, true);
  assert.equal(r.message, null);
  assert.equal(r.score, 100);
});

console.log('\n── score + fact whitelist ──');

test('a short degree alone satisfies education — "BSc 2020" must not block', () => {
  // Regression: a 10-char floor on education rejected this and refused to
  // generate for legitimate fresh graduates.
  const r = checkCompleteness({
    clientName: 'Omar Ali',
    clientJobTitle: 'Junior Analyst',
    clientEmail: 'omar@example.com',
    clientEducation: 'BSc 2020',
  });
  assert.equal(r.canGenerate, true);
});

test('bare Arabic degree also satisfies education', () => {
  const r = checkCompleteness({
    clientName: 'منة صلاح',
    clientJobTitle: 'محاسبة',
    clientPhone: '201010285601',
    clientEducation: 'بكالوريوس',
  });
  assert.equal(r.canGenerate, true);
});

test('score stays monotonic across the whole range — no saturation at 0', () => {
  const empty = checkCompleteness({});
  const softOnly = checkCompleteness({
    clientName: 'Omar Ali',
    clientJobTitle: 'Junior Analyst',
    clientEmail: 'omar@example.com',
    clientEducation: 'BSc 2020',
  });
  // Regression: subtractive scoring overshot 100 and clamped BOTH to 0, so the
  // number was useless exactly where the UI needs it.
  assert.equal(empty.score, 0);
  assert.ok(softOnly.score > empty.score, `${softOnly.score} must beat ${empty.score}`);
  assert.ok(
    softOnly.score >= 60,
    `clearing every blocking check must reach at least 60, got ${softOnly.score}`,
  );
});

test('score rises as soft gaps are filled in', () => {
  const base = {
    clientName: 'Omar Ali',
    clientJobTitle: 'Junior Analyst',
    clientEmail: 'omar@example.com',
    clientEducation: 'BSc 2020',
  };
  const bare = checkCompleteness(base).score;
  const better = checkCompleteness({ ...base, clientSkills: 'Excel, SQL', englishLevel: 'Very Good' }).score;
  assert.ok(better > bare, `${better} must beat ${bare}`);
  assert.ok(better <= 100);
});

test('collectedFactKeys is the anti-hallucination whitelist — empties excluded', () => {
  const keys = collectedFactKeys({
    clientName: 'Hoyam',
    clientJobTitle: 'HR Specialist',
    clientLinkedIn: 'معنديش',   // answered-as-none → NOT a usable fact
    clientSkills: '',
    clientExperienceList: [],
  });
  assert.ok(keys.includes('clientName'));
  assert.ok(keys.includes('clientJobTitle'));
  assert.ok(!keys.includes('clientLinkedIn'), 'a "none" answer must not become a generatable fact');
  assert.ok(!keys.includes('clientSkills'));
  assert.ok(!keys.includes('clientExperienceList'));
});

// ── "I have nothing" in the shapes Egyptians actually type it ──
//
// Every string below means the client has NO experience and NO education. If
// the gate reads any of them as content, it green-lights generation and the LLM
// is asked to write a CV for someone who told us they have nothing — so it
// invents a degree and a job history, and that CV is sold for 150 EGP under our
// name. This is the single most expensive way this system can fail.

test('a "none" answer never satisfies the experience or education check', () => {
  for (const said of [
    'مفيش',
    'مفيـــش',        // tatweel — normalisation used to run in the engine but
                      // NOT here, so this was stored as a 7-char qualification
    'مَفيش',          // diacritics
    'مافيش',
    'معنديش',
    'ماعنديش',
    'لا يوجد',
    'ليس لدي',
    'مفيش خبرات',
    'ما عندي خبرة',
    'مش موجود',
    'مش عندي خبرة',
    // Punctuated. The lexicons need whitespace or end-of-string after the
    // keyword, and people punctuate — "مفيش، خريج جديد" is the literal answer to
    // "your experience, or your qualification if you've just graduated", and it
    // was stored as REAL work experience.
    'مفيش، خريج جديد',
    'مفيش!',
    'مفيش.',
  ]) {
    const r = checkCompleteness({
      clientName: 'هيام',
      clientJobTitle: 'HR Specialist',
      clientEmail: 'h@example.com',
      clientExperience: said,
      clientEducation: said,
    });
    assert.equal(r.canGenerate, false, `"${said}" must not unblock generation`);
  }
});

test('a refusal only counts when it DOMINATES the answer', () => {
  // Applying the "none" phrases to every field caught the junk it was meant to
  // — and then kept going. These are clients stating real facts who happen to
  // open with a qualifier, and they were told the field was still missing,
  // forever: they answer the same correct way every time and can never finish.
  const base = { clientName: 'أحمد محمد', clientJobTitle: 'محاسب', clientEmail: 'a@b.com' };
  for (const exp of [
    'مش عندى خبرات كتير بس اشتغلت فودافون من ٢٠١٩',
    'مفيش خبرة كبيرة بس اشتغلت سنتين في المقاولون العرب',
  ]) {
    assert.equal(
      checkCompleteness({ ...base, clientExperience: exp }).canGenerate, true,
      `"${exp}" states real experience`,
    );
  }
  assert.equal(
    checkCompleteness({
      ...base,
      clientJobTitle: 'مش عارف المسمى بالظبط بس أنا محاسب',
      clientExperience: 'سوداتل 2016-2019',
    }).canGenerate,
    true,
    'this answer literally contains the job title',
  );

  // …but the bare refusals must still block, including the punctuated one.
  for (const exp of ['مفيش', 'مفيش، خريج جديد', 'مش عارف']) {
    assert.equal(
      checkCompleteness({ ...base, clientExperience: exp, clientEducation: exp }).canGenerate, false,
      `"${exp}" is a refusal`,
    );
  }
});

test('a phone written in Arabic-Indic digits satisfies the contact check', () => {
  // The contact rule is what lets the many clients here with no email finish at
  // all, and their number is auto-filled — so getting this wrong blocks them.
  const r = checkCompleteness({
    clientName: 'أحمد', clientJobTitle: 'محاسب',
    clientExperience: 'سوداتل 2016-2019', clientPhone: '٠١٠٢٩٠١٠٧٧٨',
  });
  assert.equal(r.canGenerate, true);
});

test('a sentence containing a phone number is not a phone number', () => {
  // This value is printed verbatim as the contact line on a CV somebody paid for.
  const r = checkCompleteness({
    clientName: 'أحمد', clientJobTitle: 'محاسب',
    clientExperience: 'سوداتل 2016-2019',
    clientPhone: 'اتصل بعد الساعة ٥ رقمي 01029010778',
  });
  assert.equal(r.canGenerate, false, 'a sentence must not pass as the contact number');
});

test('a real short answer still counts', () => {
  // The mirror image: over-tightening the "none" lexicon would block honest
  // clients. A degree name alone is a complete answer.
  for (const said of ['بكالوريوس تجارة', 'BSc 2020', 'ثانوية عامة']) {
    const r = checkCompleteness({
      clientName: 'هيام',
      clientJobTitle: 'HR Specialist',
      clientEmail: 'h@example.com',
      clientEducation: said,
    });
    assert.equal(r.canGenerate, true, `"${said}" is a real qualification`);
  }
});

test('an experience LIST is judged on content, not on having entries', () => {
  const base = { clientName: 'هيام', clientJobTitle: 'HR', clientEmail: 'h@example.com' };
  // One entry parsed from a one-word answer: no company, no dates, nothing to
  // write a work history from. Counting `.length` let it through and the
  // employers got invented.
  const empty = checkCompleteness({
    ...base,
    clientExperienceList: [{ companyName: '', jobTitle: '', startMonth: '', startYear: '', isCurrent: false }],
  });
  assert.equal(empty.canGenerate, false, 'an empty entry is not experience');

  const real = checkCompleteness({
    ...base,
    clientExperienceList: [{ companyName: 'Sudatel', jobTitle: 'HR Specialist', startMonth: '', startYear: '2016', isCurrent: false }],
  });
  assert.equal(real.canGenerate, true);
});

console.log(`\n${passed} assertions passed.\n`);
