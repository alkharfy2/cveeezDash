import './sanad-test-guard';
import { rawText } from '../sanad/qa/correction-corpus';
import assert from 'node:assert/strict';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { finishMaster, makeClause, validateMaster } from '../sanad/cv/master';
import { convertCorrectionValue, convertedValueChecker, replaceCorrectionOccurrences } from '../sanad/cv/correction-values';
import { verbatimChecker } from '../sanad/cv/verbatim';
import { resolvePlace } from '../sanad/jobs/places';
import { fakeProvider } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { syntheticFidelityVerdicts } from './sanad-translation-fidelity-helpers';
import { correctionTargetsBound, type CorrectionOp } from '../sanad/cv/correct-ops';
import type { MasterCv } from '../sanad/cv/types';
import { correctionRaw, correctionSource } from './sanad-cv-correction-fixtures';

async function main() {
  const extracted = masterFromRaw(correctionRaw, { kinds: ['text'], textLayer: true, promptVersion: 'test' }, correctionSource, true);
  assert(extracted.ok); const master = extracted.master, before = structuredClone(master);
  const dates = master.sections.experiences[0].dates!, title = master.sections.experiences[0].title, location = master.sections.contact.location!;
  const run = (ops: CorrectionOp[], correction: string, input: MasterCv = master) => applyMasterCorrection({
    providers: [fakeProvider({ ops })], readFile: async () => null,
  }, input, correction, { dataClass: 'customer' });
  for (const [text, expected] of [['5 سنين', '5 years'], ['٥ سنوات', '5 years'], ['5 سنة', '5 years'], ['سنة', '1 year'], ['سنتين', '2 years'], ['6 شهور', '6 months']]) {
    const r = await run([{ op: 'replace', clauseId: dates, text }], `خبرتي ${text} مش 4`);
    assert(r.ok, text); const c = r.master.clauses.find(c => c.id === dates)!;
    assert.equal(c.text, expected); assert.equal(c.verbatim, true); assert.equal(c.origin, 'customer_edit');
    assert.equal(r.master.clauses.find(c => c.kind === 'summary')!.text, `${expected} of civil engineering experience with Fictional Construction Company.`);
    assert.deepEqual(validateMaster(r.master), []);
  }
  console.log('✓ safe durations: Egyptian forms, Arabic-Indic digits, singular, dual and months');
  for (const [text, expected] of [['الشيخ زايد', 'Sheikh Zayed'], ['الشيخ زايد، الجيزة', 'Sheikh Zayed, Giza']]) {
    const r = await run([{ op: 'replace', clauseId: location, text }], `ساكن في ${text}`);
    assert(r.ok); assert.equal(r.master.clauses.find(c => c.id === location)!.text, expected);
    assert.equal(r.master.clauses.find(c => c.id === location)!.verbatim, true);
    assert.equal(resolvePlace(text).governorate, resolvePlace(expected).governorate);
  }
  const ar = structuredClone(master);
  Object.assign(ar.clauses.find(c => c.id === location)!, { text: 'القاهرة', lang: 'ar' });
  Object.assign(ar.clauses.find(c => c.id === dates)!, { text: 'أربع سنوات', lang: 'ar' }); finishMaster(ar);
  const unchangedScript = await run([{ op: 'replace', clauseId: location, text: 'الشيخ زايد' },
    { op: 'replace', clauseId: dates, text: '٥ سنين' }], 'ساكن في الشيخ زايد، خبرتي ٥ سنين', ar);
  assert(unchangedScript.ok);
  assert.equal(unchangedScript.master.clauses.find(c => c.id === location)!.text, 'الشيخ زايد');
  assert.equal(unchangedScript.master.clauses.find(c => c.id === dates)!.text, '٥ سنين');
  const reverse = await run([{ op: 'replace', clauseId: location, text: 'Sheikh Zayed' },
    { op: 'replace', clauseId: dates, text: '6 months' }], 'location: Sheikh Zayed, experience dates: 6 months', ar);
  assert(reverse.ok); assert.equal(reverse.master.clauses.find(c => c.id === location)!.text, 'الشيخ زايد');
  assert.equal(reverse.master.clauses.find(c => c.id === dates)!.text, '6 شهور');
  console.log('✓ known places, governorate and reverse conversions; same-script Arabic stays typed in a bilingual master');

  const replacement = '5 سنين', check = convertedValueChecker(replacement, 'en', verbatimChecker(`خبرتي ${replacement}`, true));
  assert(check('5 years')); assert(!check('6 years')); assert(!check('5 years of experience')); assert(!check('5 Years'));
  assert(!convertedValueChecker('6 سنين', 'en', verbatimChecker('5 سنين', true))('6 years'));
  assert.equal(verbatimChecker('5 سنين', true)('5 years'), false, 'global verbatim policy stays copy-only');
  for (const text of ['مهندس موقع', '5 سنين خبرة', 'حوالي 5 سنين', '-5 سنين', '5.5 سنين', 'الشيخ زايد!!', 'الشيخ زايد مصر', 'الشيخ زايد، القاهرة', 'مكان غير معروف', 'سنين'])
    assert.equal(convertCorrectionValue(text, 'en'), null, text);
  console.log('✓ derived verbatim accepts exactly fixed output; prose and unknown or inconsistent places are refused');

  const translate = async (input: MasterCv, ops: CorrectionOp[], request: string, translation: string) => {
    const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => {
      if (req.label === 'sanad.master-correct') return { ops };
      return syntheticFidelityVerdicts(req) ?? { clauses: JSON.parse(req.user).clauses.map(({ clauseId }: { clauseId: string }) =>
        ({ clauseId, text: translation })) };
    });
    const result = await applyMasterCorrection({ providers: [provider], readFile: async () => null }, input, request, { dataClass: 'customer' });
    return { result, calls: provider.calls };
  };
  const titleOp: CorrectionOp = { op: 'replace', clauseId: title, text: 'مهندس موقع' };
  const checked = await translate(master, [titleOp, { op: 'replace', clauseId: dates, text: '5 سنين' },
    { op: 'add', section: 'contact.links', kind: 'link', text: 'https://fictional.invalid/test' }],
    'المسمى الوظيفي: مهندس موقع، خبرتي 5 سنين\nhttps://fictional.invalid/test', 'Site Engineer');
  assert(checked.result.ok && !checked.result.languageAsk);
  assert.equal(checked.result.translated, 2);
  assert(checked.result.changes?.includes('Civil Engineer → Site Engineer (اتترجمت من كلامك)'));
  assert(!checked.result.changes?.includes('مهندس موقع'));
  assert.equal(checked.result.master.clauses.find(c => c.kind === 'headline')!.text, 'Site Engineer');
  assert.equal(checked.result.master.clauses.find(c => c.id === dates)!.text, '5 years');
  assert.deepEqual(validateMaster(checked.result.master), []);
  assert.deepEqual(checked.calls.slice(1).map(c => c.label), ['sanad.cv-translate', 'sanad.cv-translation-fidelity']);
  assert(checked.calls.slice(1).every(c => !c.user.includes('fictional.invalid') && !c.user.includes('5 سنين')));

  const bilingual = structuredClone(master), summary = bilingual.sections.summary[0];
  Object.assign(bilingual.clauses.find(c => c.id === summary)!, { text: 'أراجع التقارير', lang: 'ar' });
  finishMaster(bilingual);
  const toArabic = await translate(bilingual, [{ op: 'replace', clauseId: summary, text: 'Prepare reports' }],
    'summary: Prepare reports', 'إعداد التقارير');
  assert(toArabic.result.ok && !toArabic.result.languageAsk);
  assert.equal(toArabic.result.master.clauses.find(c => c.id === summary)!.text, 'إعداد التقارير');
  assert.equal(JSON.parse(toArabic.calls[1].user).lang, 'ar');
  const rejected = await translate(master, [{ op: 'add', section: 'courses', kind: 'course_name', text: 'سلامه مهنيه OSHA' },
    { op: 'add', section: 'courses.new.date', kind: 'course_date', text: '2023' }],
    'عايز اضيف كورس سلامه مهنيه OSHA خدته سنة 2023', 'Occupational Safety Course');
  assert(rejected.result.ok && rejected.result.languageAsk?.includes('OSHA'));
  assert.deepEqual(rejected.result.master, master);
  assert.deepEqual(rejected.calls.slice(1).map(c => c.label), ['sanad.cv-translate']);
  console.log('✓ edits translate in either direction, propagate checked wording and reject a dropped OSHA token');

  const blocked = await run([{ op: 'replace', clauseId: title, text: 'مهندس موقع' },
    { op: 'replace', clauseId: dates, text: '5 سنين' }], 'المسمى الوظيفي: مهندس موقع، خبرتي 5 سنين');
  assert(blocked.ok); assert(blocked.languageAsk?.includes('بالإنجليزي')); assert(blocked.languageAsk?.includes('Site Engineer'));
  assert.equal(blocked.master.clauses.find(c => c.id === title)!.text, 'Civil Engineer');
  assert.equal(blocked.master.clauses.find(c => c.id === dates)!.text, '5 years');
  const onlyBlocked = await run([{ op: 'replace', clauseId: title, text: 'مهندس موقع' }], 'المسمى الوظيفي: مهندس موقع');
  assert(onlyBlocked.ok && onlyBlocked.languageAsk); assert.deepEqual(onlyBlocked.master, master);
  const bareBlocked = await run([{ op: 'replace', clauseId: title, text: 'مهندس موقع' }], 'مهندس موقع');
  assert.deepEqual(bareBlocked, { ok: false, error: 'ambiguous_target' });
  const unchanged = await run([{ op: 'replace', clauseId: title, text: 'Civil Engineer' }], 'job title: Civil Engineer');
  assert.deepEqual(unchanged, { ok: false, error: 'no_change' });
  const followup = await run([{ op: 'replace', clauseId: title, text: 'Site Engineer' }], 'job title: Site Engineer');
  assert(followup.ok); assert.equal(followup.master.clauses.find(c => c.id === title)!.text, 'Site Engineer');
  const addBlocked = await run([{ op: 'add', section: 'experiences', kind: 'exp_title', text: 'مهندس موقع' },
    { op: 'add', section: 'skills', kind: 'skill', text: 'BIM' }], 'مهندس موقع\nBIM');
  assert(addBlocked.ok && addBlocked.languageAsk); assert.equal(addBlocked.master.sections.experiences.length, 1);
  assert(addBlocked.master.clauses.some(c => c.text === 'BIM'));
  console.log('✓ unavailable translation asks for wording while valid operations still apply and unbound targets stay protected');

  const observed = await run([{ op: 'replace', clauseId: dates, text: '5 سنين' },
    { op: 'replace', clauseId: location, text: 'الشيخ زايد' }], 'خبرتي 5 سنين مش 4، وساكن في الشيخ زايد مش 6 أكتوبر');
  assert(observed.ok); assert.equal(observed.master.version, 2);
  assert.equal(observed.master.clauses.find(c => c.id === dates)!.text, '5 years');
  assert.equal(observed.master.clauses.find(c => c.id === location)!.text, 'Sheikh Zayed');
  assert(observed.changes?.includes('Four years → 5 years'));
  assert(observed.changes?.includes('Four years of civil engineering experience with Fictional Construction Company. → 5 years of civil engineering experience with Fictional Construction Company.'));
  assert(observed.master.clauses.some(c => c.text === 'Twenty-Four years in this quoted example.'));
  assert(observed.master.clauses.some(c => c.text === 'Three years in another role.'));
  for (const ref of ['وعنواني', 'وساكنة', 'سكني', 'عايش', 'عايشة']) {
    const variant = await run([{ op: 'replace', clauseId: dates, text: '5 سنين' },
      { op: 'replace', clauseId: location, text: 'الشيخ زايد' }], `خبرتي 5 سنين مش 4، ${ref} في الشيخ زايد مش 6 أكتوبر`);
    assert(variant.ok, ref);
    assert.equal(variant.master.clauses.find(c => c.id === location)!.text, 'Sheikh Zayed', ref);
    assert.equal(variant.master.clauses.find(c => c.id === dates)!.text, '5 years', ref);
    assert(variant.changes?.includes('→ 5 years of civil engineering experience'), ref);
  }
  const locationOp: CorrectionOp = { op: 'replace', clauseId: location, text: 'الشيخ زايد' };
  const datesOp: CorrectionOp = { op: 'replace', clauseId: dates, text: '5 سنين' };
  for (const prefix of ['', 'و', 'ف', 'ب', 'ل', 'ك', 'وب', 'ول', 'وال', 'بال', 'لل']) {
    assert(correctionTargetsBound(master, [locationOp], `${prefix}عنواني: الشيخ زايد`), `${prefix}عنواني`);
    assert(correctionTargetsBound(master, [datesOp], `${prefix}سنين الخبرة: 5 سنين`), `${prefix}سنين الخبرة`);
  }
  for (const ref of ['خبرتي', 'خبرة', 'سنين الخبرة']) assert(correctionTargetsBound(master, [datesOp], `${ref}: 5 سنين`), ref);
  for (const ref of ['والعنوان', 'بالعنوان', 'فالعنوان', 'كالعنوان'])
    assert(correctionTargetsBound(master, [locationOp], `${ref}: الشيخ زايد`), ref);
  for (const ref of ['وسكن', 'فاكس', 'وساكنين', 'وعنوانية', 'ووساكن', 'وaddress'])
    assert.equal(correctionTargetsBound(master, [locationOp], `${ref}: الشيخ زايد`), false, ref);
  assert.equal(correctionTargetsBound(master, [datesOp], 'فاكس: 5 سنين'), false);
  for (const clause of master.clauses)
    assert.equal(correctionTargetsBound(master, [{ op: 'delete', clauseId: clause.id }], 'فاكس'), false, `فاكس cannot bind ${clause.kind}`);
  const summaryOp: CorrectionOp = { op: 'replace', clauseId: master.sections.summary[0], text: 'Updated description' };
  assert(correctionTargetsBound(master, [summaryOp], 'ونبذة عني: Updated description'));
  assert.equal(correctionTargetsBound(master, [summaryOp], 'نبذة وعني: Updated description'), false, 'only the first reference word may carry a proclitic');
  const repeated = structuredClone(master);
  repeated.clauses.push({ ...master.clauses.find(c => c.id === dates)!, id: 'c9999', text: 'Three years' });
  assert.equal(correctionTargetsBound(repeated, [datesOp], 'وخبرتي: 5 سنين'), false, 'a field reference cannot disambiguate repeated kinds');
  console.log('✓ Arabic field references accept bounded first-word proclitics and reject other words, suffixes and repeated kinds');
  assert.equal(replaceCorrectionOccurrences('FOUR  years; four years.', 'Four years', '5 years'), '5 years; 5 years.');
  assert.equal(replaceCorrectionOccurrences('Twenty-Four years; Four yearsmanship; Four years', 'Four years', '5 years'), 'Twenty-Four years; Four yearsmanship; 5 years');
  assert.equal(replaceCorrectionOccurrences('خِبرة أربع سنوات وخبرة أربع سنوات', 'خبرة أربع سنوات', 'خمس سنوات'), 'خمس سنوات وخبرة أربع سنوات');
  const many = structuredClone(master);
  for (let i = 0; i < 7; i++) {
    const c = makeClause(`c${many.clauses.length + 1}`, 'exp_bullet', `Four years on project ${i}.`, 'extracted', () => true)!;
    many.clauses.push(c); many.sections.experiences[0].bullets.push(c.id);
  }
  finishMaster(many);
  const cascade = await run([{ op: 'replace', clauseId: dates, text: '5 سنين' }], 'خبرتي 5 سنين', many);
  assert(cascade.ok); for (let i = 0; i < 7; i++) assert(cascade.changes?.includes(`Four years on project ${i}. → 5 years on project ${i}.`));
  const invalid = await run([{ op: 'replace', clauseId: dates, text: '5 سنين' }, { op: 'delete', clauseId: 'c9999' }], 'خبرتي 5 سنين');
  assert.deepEqual(invalid, { ok: false, error: 'invalid_output' }); assert.deepEqual(master, before);
  console.log('✓ observed correction is atomic and consistent; boundaries, other numbers and every extra change are preserved');
}
main().catch(error => { console.error(error); process.exitCode = 1; });

async function sourceKindRegressions() {
  const proseKinds = ['summary', 'exp_bullet', 'edu_note', 'project_desc'];
  for (const [phrase, replacement] of [['Four years', '5 years'], ['أربع سنوات', 'خمس سنوات']]) {
    const arabic = phrase === 'أربع سنوات';
    const raw = { ...correctionRaw, name: phrase, headline: phrase,
      summary: [phrase, arabic ? `${phrase} من الخبرة في الهندسة المدنية.` : `${phrase} of civil engineering experience.`,
        'Contact person.qa@example.invalid, 01000000101, https://example.invalid/profile.'],
      contact: { email: 'person.qa@example.invalid', phone: '01000000101', location: phrase,
        links: ['https://example.invalid/profile'] },
      experiences: [{ title: phrase, company: phrase, location: phrase, dates: phrase,
        bullets: [phrase, arabic ? `${phrase} في الموقع.` : `${phrase} on site.`] }],
      education: [{ degree: phrase, field: phrase, institution: phrase, dates: phrase, notes: [phrase] }],
      certifications: [{ name: phrase, issuer: phrase, date: phrase }],
      courses: [{ name: phrase, provider: phrase, date: phrase }],
      activities: [{ name: phrase, organization: phrase, date: phrase }],
      skills: [phrase], languages: [{ name: phrase, level: phrase }],
      projects: [{ name: phrase, description: phrase }] };
    const extracted = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'test' },
      rawText(raw), true);
    assert(extracted.ok);
    const master = extracted.master, before = structuredClone(master);
    const contacts: Record<string, string> = { email: 'updated.qa@example.invalid', phone: '01000000909',
      link: 'https://example.invalid/updated' };
    for (const source of master.clauses.filter((c, i, clauses) => clauses.findIndex(other => other.kind === c.kind) === i)) {
      const next = contacts[source.kind] ?? replacement;
      const result = await applyMasterCorrection({ providers: [fakeProvider({ ops: [
        { op: 'replace', clauseId: source.id, text: next },
      ] })], readFile: async () => null }, master, `Replace ${source.text} with ${next}`, { dataClass: 'customer' });
      assert(result.ok, `${phrase}: ${source.kind}`);
      for (const clause of master.clauses) {
        const phraseSource = proseKinds.includes(source.kind) || source.kind === 'exp_dates';
        const matchingHeadline = source.kind === 'exp_title' && clause.kind === 'headline' && clause.text === source.text;
        const expected = clause.id === source.id || matchingHeadline ? next
          : phraseSource && proseKinds.includes(clause.kind)
            ? replaceCorrectionOccurrences(clause.text, source.text, next) : clause.text;
        const actual: MasterCv['clauses'][number] = result.master.clauses.find(c => c.id === clause.id)!;
        assert.equal(actual.text, expected, `${phrase}: ${source.kind} -> ${clause.kind}`);
        if (expected === clause.text) assert.deepEqual(actual, clause, `${source.kind} leaves ${clause.kind} untouched`);
      }
      assert.deepEqual(validateMaster(result.master), []);
    }
    assert.deepEqual(master, before, 'source master remains unchanged');
  }
  console.log('✓ English and Arabic source-kind matrix: prose and exp_dates propagate only to prose; all other sources stay local except exact title/headline matches');

  const extracted = masterFromRaw({ ...correctionRaw, experiences: [{ ...correctionRaw.experiences[0], bullets: ['years'] }] },
    { kinds: ['text'], textLayer: true, promptVersion: 'test' }, `${correctionSource}\nyears`, true);
  assert(extracted.ok);
  const master = extracted.master, bullet = master.sections.experiences[0].bullets[0];
  const result = await applyMasterCorrection({ providers: [fakeProvider({ ops: [
    { op: 'replace', clauseId: bullet, text: 'months' },
  ] })], readFile: async () => null }, master, 'Replace years with months', { dataClass: 'customer' });
  assert(result.ok);
  assert.equal(result.master.clauses.find(c => c.id === bullet)!.text, 'months');
  assert.equal(result.master.clauses.find(c => c.kind === 'summary')!.text, correctionRaw.summary[0]);
  console.log('✓ a single word in prose does not cascade');
}
sourceKindRegressions().catch(error => { console.error(error); process.exitCode = 1; });
