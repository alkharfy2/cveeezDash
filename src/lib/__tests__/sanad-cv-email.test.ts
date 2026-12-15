import './sanad-test-guard';
import assert from 'node:assert/strict';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { composeEmail, compositionLanguage, usableClause, phrasingVariant } from '../sanad/cv/email';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { validateComposed, scanClaimTokens } from '../sanad/cv/validate';
import { TEMPLATE_REGISTRY, wordCount } from '../sanad/cv/segments';
import { answerRequestedFields, requestedAnswerValues, formatNoticeEn, formatNoticeAr, hasPlaceholder, literalSubject, subjectSegments } from '../sanad/cv/requested';
import { finishMaster } from '../sanad/cv/master';

const masterAnswers = { expected_salary: { text: '15000 EGP', atMs: 1, inboundId: 'salary' },
  current_salary: { text: '12000 EGP', atMs: 1, inboundId: 'current' } };
let outputs = 0, languageHolds = 0;
for (let i = 0; i < MASTER_CV_FIXTURES.length; i++) for (let j = 0; j < JOB_POST_FIXTURES.length; j++) {
  const master = validationMaster(i), brief = validationBrief(j), selection = tailorFromMaster(master, brief, { years: 5 });
  const args = { master, brief, selection, answers: { noticePeriod: 'two_weeks' as const, salaryFloorEgp: 987654 }, masterAnswers, years: 5, variantSeed: 'app-fixture' };
  const email = composeEmail(args);
  assert.deepEqual(composeEmail(args), email, 'stable seed');
  if ('blocked' in email) { assert.equal(email.blocked, 'lang_mismatch'); languageHolds++; continue; }
  outputs++; assert.equal(email.words, wordCount(email.body.text)); assert(email.words <= 120);
  assert(!email.body.text.includes('987654'));
  if (j === 0) assert.equal(email.subject.text, 'Site Engineer – Ref SE-12', 'F3-literal-label-stripped');
  if (j === 1) assert.equal(email.subject.text, brief.title, 'F3-Arabic-title-instruction-resolved');
  if (j === 2) assert.equal(email.subject.text, 'Cost Accountant / CA-7');
  if (brief.confidential) assert(!email.body.segments.some(s => s.kind === 'job' && s.field === 'employer'));
  const lang = compositionLanguage(brief);
  const ctx = { answers: args.answers, masterAnswers, lang };
  for (const composed of [email.subject, email.body]) {
    const result = validateComposed({ composed, master, selection, brief,
      postText: `${brief.title}\n${brief.employerName ?? ''}\n${JOB_POST_FIXTURES[j].description}`, answers: requestedAnswerValues(ctx), years: 5 });
    assert(result.ok, `fixture ${i}/${j}: ${result.violations.map(v => v.code).join(',')}`);
    assert(composed.segments.filter(s => s.kind === 'template').every(s => {
      const t = TEMPLATE_REGISTRY[s.templateId];
      return t.lang === lang || !/\p{L}/u.test(t.text);
    }));
  }
}
assert(outputs > 0 && languageHolds > 0);
const master = validationMaster(), brief = { ...validationBrief(3), subjectInstruction: null }, selection = tailorFromMaster(master, brief, { years: 5 });
const args = { master, selection, brief, answers: {}, years: 5, variantSeed: 'a' };
// S3#10: only field-naming brackets are templates; literal subjects, quoted Arabic text and routing codes stay literal.
for (const [text, placeholder] of [['[Mechanical Engineer]', false], ['[ACC-24] Accountant', false], ['التقديم على وظيفة «محاسب»', false],
  ['Contact <hr@acme.test>', false], ['[Your Name] - Accountant', true], ['اكتب [المسمى الوظيفي] في الموضوع', true], ['[Position_Title]', true]] as const)
  assert.equal(hasPlaceholder(text), placeholder, text);
for (const token of ['[Job Title]', '{name}', '<role>', '«Job Title»']) {
  const instruction = 'Subject: Application for ' + token + ' - Ref 123';
  assert.equal(literalSubject(instruction), null);
  assert.deepEqual(composeEmail({ ...args, brief: { ...brief, subjectInstruction: instruction } }), { blocked: 'subject_unresolved' });
  assert.deepEqual(composeEmail({ ...args, brief: { ...brief, employerName: token, confidential: false } }), { blocked: 'subject_unresolved' });
}
// Stage 3 #3: compose every requested subject field; the shared provenance gate rejects placeholders.
for (const instruction of ['Subject: Job title - Your name', 'Please use "Senior Accountant" and your name as the subject.']) {
  const b = { ...brief, title: 'Senior Accountant', subjectInstruction: instruction };
  assert.equal(literalSubject(instruction), null);
  const result = composeEmail({ ...args, brief: b });
  assert(!('blocked' in result));
  assert(result.subject.text.includes(b.title));
  assert(result.subject.segments.some(s => s.kind === 'clause'), 'requested name comes from the approved CV');
  assert(validateComposed({ composed: result.subject, master, selection, brief: b, postText: b.title, answers: {}, years: 5 }).ok);
  const literal = { text: 'Job title - Your name', segments: [{ kind: 'job' as const, field: 'subject' as const, text: 'Job title - Your name' }] };
  assert.equal(validateComposed({ composed: literal, master, selection, brief: b, postText: b.title, answers: {}, years: 5 }).ok, false);
}
assert.equal(subjectSegments({ ...brief, title: 'Other role', subjectInstruction: 'Please use "Senior Accountant" and your name as the subject.' },
  { kind: 'job', field: 'title', text: 'Name' }), null, 'an unresolved quoted fragment must never produce a name-only subject');
for (const [instruction, literal] of [['Subject: Accountant Application - Cairo', 'Accountant Application - Cairo'],
  ['"Ref 2231 Accountant"', 'Ref 2231 Accountant'], ['الموضوع: محاسب', 'محاسب'],
  ['Subject: Codex Application', 'Codex Application']]) assert.equal(literalSubject(instruction), literal);
// A template mixed with the employer's own words is held: never drop their words or send the placeholder.
assert.equal(literalSubject('Subject: Job Title Specialist'), 'Job Title Specialist');
for (const instruction of ['Subject: Accountant - your name', 'Subject: Application for job title - your name']) {
  assert.equal(literalSubject(instruction), null);
  assert.equal(subjectSegments({ ...brief, title: 'Senior Accountant', subjectInstruction: instruction },
    { kind: 'job', field: 'title', text: 'Name' }), null, `held: ${instruction}`);
}
assert.equal(new Set(Array.from({ length: 30 }, (_, n) => {
  const email = composeEmail({ ...args, variantSeed: String(n) }); assert(!('blocked' in email)); return email.body.text;
})).size, 3);
assert.equal(new Set(Array.from({ length: 30 }, (_, n) => phrasingVariant(String(n)))).size, 3);
for (const [instruction, expected] of [
  ['Put the job title in the subject line.', brief.title],
  ['Use exactly [ACC-24] as the subject.', '[ACC-24]'],
  ['Subject line: "Site Engineer – Ref SE-12"', 'Site Engineer – Ref SE-12'],
  ['العنوان: "ACC-24"', 'ACC-24'], ['الموضوع: "ACC-24"', 'ACC-24'],
] as const) {
  const result = composeEmail({ ...args, brief: { ...brief, subjectInstruction: instruction } });
  assert(!('blocked' in result)); assert.equal(result.subject.text, expected, 'F3/F4-subject-value');
}
assert.deepEqual(composeEmail({ ...args, brief: { ...brief, subjectInstruction: 'Follow the special directions in the subject.' } }),
  { blocked: 'subject_unresolved' }, 'F3-unknown-instruction-held');
for (const reference of ['رقم الوظيفة', 'رقم الإعلان']) for (const instruction of [
  `اكتب ${reference} في الموضوع`, `اكتب «${reference}» في الموضوع`, `الموضوع: "${reference}"`,
]) {
  const withCode = { ...brief, subjectInstruction: instruction,
    requestedFields: [{ kind: 'code' as const, label: reference, value: 'ACC-24' }] };
  const resolved = composeEmail({ ...args, brief: withCode });
  assert(!('blocked' in resolved));
  assert.equal(resolved.subject.text, 'ACC-24', 'REQ-F3-Arabic-job-number-resolved');
  assert.deepEqual(resolved.subject.segments, [{ kind: 'job', field: 'code', text: 'ACC-24' }], 'REQ-F3-verified-code-provenance');
  for (const requestedFields of [[], [{ kind: 'code' as const, label: reference, value: null }]])
    assert.deepEqual(composeEmail({ ...args, brief: { ...withCode, requestedFields } }),
      { blocked: 'subject_unresolved' }, 'REQ-F3-missing-code-held');
}
assert.deepEqual(composeEmail({ ...args, brief: { ...brief, subjectInstruction: 'اكتب رقم التليفون في الموضوع' } }),
  { blocked: 'subject_unresolved' }, 'REQ-F3-phone-number-not-job-code');
const referenced = composeEmail({ ...args, brief: { ...brief, subjectInstruction: 'Put the job title, code and your name in the subject line.',
  requestedFields: [{ kind: 'code', label: 'Quote code ACC-24', value: 'ACC-24' }] } });
assert(!('blocked' in referenced)); assert(referenced.subject.segments.some(s => s.kind === 'clause'));
assert(referenced.subject.segments.some(s => s.kind === 'job' && s.field === 'code'));
const confidential = composeEmail({ ...args, brief: { ...brief, confidential: true, employerName: 'Hidden Employer' } });
assert(!('blocked' in confidential)); assert(!confidential.body.text.includes('Hidden Employer'));
assert.deepEqual(composeEmail({ ...args, selection: { ...selection, sections: { ...selection.sections, name: null } } }), { blocked: 'no_name' });
const salaryBrief = { ...brief, requestedFields: [{ kind: 'expected_salary' as const, label: 'expected salary', value: null }] };
assert.deepEqual(answerRequestedFields(salaryBrief, { answers: { salaryFloorEgp: 987654 }, lang: 'en' }).needsAnswer, [{ kind: 'expected_salary', label: 'expected salary' }]);
assert.deepEqual(composeEmail({ ...args, brief: salaryBrief, masterAnswers: { expected_salary: { text: 'word '.repeat(130), atMs: 1, inboundId: 'long' } } }), { blocked: 'too_long' });
const skillsBrief = validationBrief(0), skillsSelection = tailorFromMaster(master, skillsBrief, { years: 5 });
let droppedSkills = false;
for (let n = 70; n < 120; n++) {
  const email = composeEmail({ ...args, brief: skillsBrief, selection: skillsSelection,
    masterAnswers: { expected_salary: { text: 'word '.repeat(n), atMs: 1, inboundId: 'long' } } });
  if (!('blocked' in email) && !email.body.segments.some(s => s.kind === 'template' && s.templateId === 'skills.en')) {
    droppedSkills = true; assert(email.words <= 120); assert(email.body.text.includes('Please find my CV attached.')); break;
  }
}
assert(droppedSkills, 'drop skills before refusing a long email');
assert.deepEqual(['immediate', 'two_weeks', 'one_month', 'more'].map(x => formatNoticeEn(x as Parameters<typeof formatNoticeEn>[0])), ['immediate', 'two weeks', 'one month', 'more than one month']);
assert.deepEqual(['immediate', 'two_weeks', 'one_month', 'more'].map(x => formatNoticeAr(x as Parameters<typeof formatNoticeAr>[0])), ['فورًا', 'أسبوعان', 'شهر', 'أكثر من شهر']);
const requested = { ...brief, requestedFields: [
  { kind: 'expected_salary' as const, label: 'expected salary', value: null },
  { kind: 'current_salary' as const, label: 'current salary', value: null },
  { kind: 'notice_period' as const, label: 'notice period', value: null },
  { kind: 'code' as const, label: 'code', value: 'aB-12' },
  { kind: 'other' as const, label: 'portfolio samples', value: null },
] };
const fields = answerRequestedFields(requested, { answers: { noticePeriod: 'one_month', salaryFloorEgp: 987654 }, masterAnswers, lang: 'en' });
assert.equal(fields.lines.length, 4); assert.deepEqual(fields.needsAnswer, [{ kind: 'other', label: 'portfolio samples' }]);
assert.deepEqual(fields.lines[3].at(-1), { kind: 'job', field: 'code', text: 'aB-12' });
assert.equal(answerRequestedFields(requested, { answers: {}, lang: 'ar' }).needsAnswer.length, 4);
// Foreign headline prose is dropped; a source tool name is allowed, foreign prose containing it is not.
assert(usableClause({ id: 'c999', kind: 'skill', lang: 'en', text: 'AutoCAD', origin: 'extracted', verbatim: true }, 'ar'));
assert.equal(usableClause({ id: 'c999', kind: 'skill', lang: 'en', text: 'I use AutoCAD daily', origin: 'extracted', verbatim: true }, 'ar'), null);
const foreign = structuredClone(master), foreignHeadline = foreign.clauses.find(c => c.id === foreign.sections.headline)!;
foreignHeadline.text = 'مهندس مدني'; foreignHeadline.lang = 'ar'; finishMaster(foreign);
const foreignSelection = tailorFromMaster(foreign, brief, { years: 5 }); foreignSelection.sections.headline = foreignHeadline.id;
const dropped = composeEmail({ ...args, master: foreign, selection: foreignSelection });
assert(!('blocked' in dropped));
assert(!dropped.body.segments.some(s => s.kind === 'clause' && s.clauseId === foreignHeadline.id));
for (const [id, entry] of Object.entries(TEMPLATE_REGISTRY)) {
  assert(!scanClaimTokens(entry.text).some(t => t.kind !== 'latin'), id);
  // Whole words only: «دي» is also a substring of formal words such as «التقديم».
  if (entry.lang === 'ar') assert(!/(?<!\p{L})(?:عايز|بتاع|ابعت|ده|دي)(?!\p{L})/u.test(entry.text), `formal Arabic: ${id}`);
}
console.log(`✓ email fixture cross product: ${outputs} validated, ${languageHolds} language holds; variants, requests and word limits`);
