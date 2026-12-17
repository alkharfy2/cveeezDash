import './sanad-test-guard';
import { syntheticFidelityVerdicts } from './sanad-translation-fidelity-helpers';
import assert from 'node:assert/strict';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { finishMaster, validateMaster, makeClause } from '../sanad/cv/master';
import { masterGaps, missingCore, gapKey, interviewInstruction, type MasterGap } from '../sanad/cv/gaps';
import { validateSuggestion, suggestMaster } from '../sanad/cv/suggest';
import { applyInterviewCorrection } from '../sanad/cv/correct-master';
import { checkTranslatedClause } from '../sanad/cv/translate';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { fakeProvider, THROW } from '../sanad/llm/fake';
import { fixtureMaster } from './sanad-cv-helpers';
import { masterToCvV2, printedFields } from '../sanad/cv/render-master';
import { expectedPrintedStrings, validateTailoredCv } from '../sanad/cv/validate-cv';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { validationBrief } from './sanad-cv-validation-helpers';
import { validateModelPiece } from '../sanad/cv/model-piece';
import { printedFieldText } from '../sanad/cv/selection-to-cv';
import type { MasterCv } from '../sanad/cv/types';

function thin(): MasterCv {
  const raw = { ...structuredClone(MASTER_CV_FIXTURES[0].golden), name: 'Synthetic Person', headline: null,
    summary: [], contact: { email: null, phone: null, location: null, links: [] },
    experiences: [], education: [], certifications: [], courses: [], activities: [], skills: [], languages: [], projects: [] };
  const result = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'test' }, 'Synthetic Person', true);
  assert(result.ok); return result.master;
}
function addJob(master: MasterCv, title: string, dates: string | null) {
  const i = master.sections.experiences.length + 1;
  let serial = Math.max(0, ...master.clauses.map(c => Number(c.id.slice(1))));
  const add = (kind: 'exp_title' | 'exp_dates', text: string) => {
    const c = makeClause(`c${++serial}`, kind, text, 'customer_edit', () => true)!; master.clauses.push(c); return c.id;
  };
  master.sections.experiences.push({ id: `x${i}`, title: add('exp_title', title), company: null, location: null,
    dates: dates ? add('exp_dates', dates) : null, start: null, end: null, bullets: [] });
  finishMaster(master);
}
async function apply(master: MasterCv, gap: MasterGap, answer: string, output?: unknown, approvedLines?: string[], years?: number | null) {
  const provider = fakeProvider(output ?? THROW);
  const result = await applyInterviewCorrection({ providers: [provider], readFile: async () => null }, master,
    { gap, answer, text: `${interviewInstruction(gap)}: ${answer}`, years, ...(approvedLines ? { approvedLines } : {}) });
  return { result, provider };
}
async function main() {
  // A: code-owned priority, cap, recency, and both fresh-graduate branches.
  const master = thin();
  addJob(master, 'Accountant', '2018 - 2020'); addJob(master, 'Site Engineer', '2024 - present');
  addJob(master, 'Accountant', null); addJob(master, 'Accountant', null);
  const gaps = masterGaps(master, { years: 4, freshGrad: false });
  assert.deepEqual(gaps.map(g => g.kind), ['contact', 'headline', 'dates', 'tasks', 'tasks', 'tasks', 'education', 'courses', 'languages', 'skills']);
  assert.equal(gaps.length, 10);
  assert.equal(gaps[2].itemId, 'x3');
  assert.deepEqual(gaps.filter(g => g.kind === 'tasks').map(g => g.itemId), ['x2', 'x1', 'x3']);
  assert(!gaps.some(g => g.itemId === 'x4'));
  assert(!gaps.some(g => g.kind === 'summary' || g.kind === 'projects'));
  assert.equal(new Set(gaps.map(gapKey)).size, gaps.length);
  const fresh = masterGaps(thin(), { years: 9, freshGrad: false });
  assert(fresh.some(g => g.kind === 'graduation_project')); assert(fresh.some(g => g.kind === 'training'));
  assert(masterGaps(master, { years: 0.5, freshGrad: false }).some(g => g.kind === 'graduation_project'));
  const full = await fixtureMaster();
  const noProjects = structuredClone(full); noProjects.sections.projects = []; noProjects.sections.summary = [];
  noProjects.clauses = noProjects.clauses.filter(c => !['project_name', 'project_desc', 'summary'].includes(c.kind)); finishMaster(noProjects);
  // Engineering is inferred from master facts, never guessed from WhatsApp identity.
  const engineer = structuredClone(noProjects); engineer.clauses.find(c => c.id === engineer.sections.headline)!.text = 'Site Engineer';
  finishMaster(engineer);
  assert(masterGaps(engineer, { years: 5, freshGrad: false }).some(g => g.kind === 'projects'));
  assert.equal(masterGaps(noProjects, { years: 4, freshGrad: false }).at(-1)?.kind, 'summary');
  const summaryMaster = (text: string) => {
    const m = structuredClone(full), old = new Set(m.sections.summary);
    const summary = makeClause(`c${Math.max(...m.clauses.map(c => Number(c.id.slice(1)))) + 1}`, 'summary', text, 'customer_edit', () => true)!;
    m.clauses = [...m.clauses.filter(c => !old.has(c.id)), summary]; m.sections.summary = [summary.id]; finishMaster(m); return m;
  };
  const yearsGap: MasterGap = { kind: 'summary', suggestion: true, label: 'years' };
  const yearsMaster = summaryMaster('Civil site engineer working on residential and commercial concrete buildings.');
  const yearsContext = { years: 6, freshGrad: false };
  assert.deepEqual(masterGaps(yearsMaster, yearsContext).at(-1), yearsGap);
  for (const summary of ['Civil engineer with 6 years of experience', 'مهندس موقع بخبرة 6 سنين', 'مهندس موقع بخبرة ست سنوات',
    'Civil engineer with six years of experience', 'Civil engineer with 6+ years of experience', 'Civil engineer with 6 yrs of experience',
    'مهندس موقع بخبرة ٦ أعوام', 'Civil engineer with 6-year experience']) {
    assert(!masterGaps(summaryMaster(summary), yearsContext).some(g => g.label === 'years'), summary);
  }
  assert(!masterGaps(summaryMaster('Civil engineer with 6 years of experience'), { ...yearsContext, years: 6.5 }).some(g => g.label === 'years'), 'floor of the card years');
  assert(!masterGaps(summaryMaster('Civil engineer with 6.5 years of experience'), { ...yearsContext, years: 6.5 }).some(g => g.label === 'years'), 'fractional card years');
  assert(masterGaps(summaryMaster('Civil engineer working on 6 buildings'), yearsContext).some(g => g.label === 'years'), 'a project count is not a duration');
  for (const years of [null, 0, 0.5, NaN, Infinity]) assert(!masterGaps(yearsMaster, { ...yearsContext, years }).some(g => g.label === 'years'));
  const yearsProjects = structuredClone(yearsMaster), oldProjects = new Set(yearsProjects.sections.projects.flatMap(p => [p.name, p.description]));
  yearsProjects.sections.projects = []; yearsProjects.clauses = yearsProjects.clauses.filter(c => !oldProjects.has(c.id)); finishMaster(yearsProjects);
  assert.deepEqual(masterGaps(yearsProjects, yearsContext).slice(-3).map(g => g.kind), ['projects', 'linkedin', 'summary']);
  assert.equal(new Set(masterGaps(yearsProjects, yearsContext).map(gapKey)).size, masterGaps(yearsProjects, yearsContext).length);
  const yearsLines = ['Civil engineer with 6 years of experience', 'Supervise site work', 'Prepare progress reports'];
  assert(validateSuggestion(yearsMaster, yearsGap, yearsLines, 6));
  assert(!validateSuggestion(yearsMaster, yearsGap, ['Civil engineer with experience', ...yearsLines.slice(1)], 6), 'the draft must state the card years in digits');
  assert(!validateSuggestion(yearsMaster, yearsGap, ['Civil engineer with 16 years of experience', ...yearsLines.slice(1)], 6), 'a larger count cannot supply the card years');
  const swapped = ['Experienced civil engineer with 5 years of experience.', 'Managed a team of 5 engineers.', 'Prepared project reports.'];
  assert(!validateSuggestion(yearsMaster, yearsGap, swapped, 5));
  assert(!(await apply(yearsMaster, yearsGap, swapped.join('\n'), undefined, swapped, 5)).result.ok);
  assert(validateSuggestion(yearsMaster, yearsGap, [swapped[0], ...yearsLines.slice(1)], 5.8));
  assert(validateSuggestion(yearsMaster, yearsGap, ['Civil engineer with 5 years', ...yearsLines.slice(1)], 5.8));
  const tokenDraft = ['Civil engineer with {duration}', ...yearsLines.slice(1)];
  assert.deepEqual(await suggestMaster({ providers: [fakeProvider({ lines: tokenDraft })], readFile: async () => null },
    yearsMaster, yearsGap, 6.8), yearsLines);
  const yearsProvider = fakeProvider({ lines: yearsLines });
  assert.deepEqual(await suggestMaster({ providers: [yearsProvider], readFile: async () => null }, yearsMaster, yearsGap, 6), yearsLines);
  assert(yearsProvider.calls[0].system.includes('REPLACE the existing summary'));
  const yearsRequest = JSON.parse(yearsProvider.calls[0].user);
  assert.equal(yearsRequest.years, 6); assert.equal(yearsRequest.summary, yearsMaster.clauses.find(c => c.id === yearsMaster.sections.summary[0])!.text);
  assert.equal(await suggestMaster({ providers: [fakeProvider({ lines: ['Civil engineer with experience', ...yearsLines.slice(1)] })], readFile: async () => null }, yearsMaster, yearsGap, 6), null);
  const oldSummaryIds = [...yearsMaster.sections.summary], beforeYears = structuredClone(yearsMaster);
  const yearsApplied = await apply(yearsMaster, yearsGap, yearsLines.join('\n'), undefined, yearsLines, 6);
  assert(yearsApplied.result.ok);
  assert.deepEqual(yearsApplied.result.master.sections.summary.map(id => yearsApplied.result.ok && yearsApplied.result.master.clauses.find(c => c.id === id)!.text), yearsLines);
  assert(!yearsApplied.result.master.clauses.some(c => oldSummaryIds.includes(c.id)), 'approval removes the old summary clauses');
  assert.deepEqual(yearsMaster, beforeYears, 'replacement operates on a detached master');
  const editedAnswer = 'مهندس موقع بخبرة 6 سنين';
  const editProvider = fakeProvider((req: SanadStructuredRequest<unknown>) => syntheticFidelityVerdicts(req) ?? {
    clauses: JSON.parse(req.user).clauses.map((c: { clauseId: string }) => ({ clauseId: c.clauseId, text: 'Site engineer with 6 years of experience' })),
  });
  const yearsEdited = await applyInterviewCorrection({ providers: [editProvider], readFile: async () => null }, yearsMaster,
    { gap: yearsGap, answer: editedAnswer, text: `${interviewInstruction(yearsGap)}: ${editedAnswer}`, years: 6 });
  assert(yearsEdited.ok); assert.equal(yearsEdited.master.sections.summary.length, 1);
  assert(!yearsEdited.master.clauses.some(c => oldSummaryIds.includes(c.id)));
  assert.equal(yearsEdited.master.clauses.find(c => c.id === yearsEdited.master.sections.summary[0])!.text, 'Site engineer with 6 years of experience');
  assert(editProvider.calls.some(c => c.label === 'sanad.cv-translation-fidelity'), 'edited text keeps translation and fidelity checks');

  // B: fail closed on identifiers, credentials, boasts, numbers/number words, percentages and length.
  const tasks: MasterGap = { kind: 'tasks', itemId: 'x1', suggestion: true };
  const safe = ['Prepare reports', 'Review records', 'Maintain documents'];
  assert(validateSuggestion(master, tasks, safe));
  assert(!validateSuggestion(master, tasks, ['Acme accountant experienced in reporting', ...safe.slice(1)]));
  assert(!validateSuggestion(master, tasks, ['acme accountant experienced in reporting', ...safe.slice(1)]));
  assert(validateSuggestion(master, tasks, ['Prepare monthly reports', ...safe.slice(1)]));
  for (const opener of ['Prepared', 'Prepares', 'Preparing', 'Managed', 'Managing', 'Supervised', 'Analyzed', 'Applied', 'Supplies'])
    assert.equal(validateSuggestion(master, tasks, [`${opener} monthly reports`, ...safe.slice(1)]), opener !== 'Applied', opener); // «apply» is not a listed opener
  const knownStart = structuredClone(master); knownStart.clauses[0].text += ' Acme';
  assert(validateSuggestion(knownStart, tasks, ['Acme accountant experienced in reporting', ...safe.slice(1)]));
  for (const text of ['Prepare 999 reports', 'Prepare forty reports', 'Prepare 10% reports', 'Review Microsoft records',
    'Certified accountant', 'Driving licence', 'Bachelor degree', 'Best accountant', 'Award winner',
    'درجة بتقدير امتياز', 'حاصل على شهادة', 'Prepare reports at Acme']) {
    assert(!validateSuggestion(master, tasks, [text, ...safe.slice(1)]), text);
  }
  assert(!validateSuggestion(master, tasks, ['x'.repeat(301), ...safe.slice(1)]));
  assert(!validateSuggestion(master, { kind: 'tasks', itemId: 'x99' }, safe));
  const numberSource = structuredClone(master);
  const bullet = makeClause(`c${Math.max(...numberSource.clauses.map(c => Number(c.id.slice(1)))) + 1}`,
    'exp_bullet', 'Prepare 999 reports and review forty records', 'customer_edit', () => true)!;
  numberSource.clauses.push(bullet); numberSource.sections.experiences.find(x => x.id === 'x1')!.bullets.push(bullet.id); finishMaster(numberSource);
  assert(validateSuggestion(numberSource, tasks, ['Prepare 999 reports', 'Review forty records', 'Maintain documents']));
  assert(!validateSuggestion(numberSource, { ...tasks, itemId: 'x2' }, ['Prepare 999 reports', ...safe.slice(1)]), 'another job cannot supply a number');
  assert(!validateSuggestion(numberSource, { ...tasks, itemId: 'x2' }, ['Review forty records', ...safe.slice(1)]), 'number words also belong to their job');
  // #92: drafted lines may use ordinary new words (the customer approves each one); names, numbers and claims may not.
  assert(validateSuggestion(master, { kind: 'summary', suggestion: true }, safe), 'summary may use ordinary words');
  assert(!validateSuggestion(master, tasks, ['Prepare 5 reports', ...safe.slice(1)]), 'years are unknown without the card');
  assert(!validateSuggestion(master, tasks, ['Prepare reports for 5 teams', ...safe.slice(1)], 5), 'the card years cannot supply task numbers');
  assert(validateSuggestion(master, { kind: 'summary', suggestion: true }, ['Accountant with 5 years of experience', ...safe.slice(1)], 5),
    'the card years are a known number for summaries');
  assert(validateSuggestion(numberSource, { kind: 'summary', suggestion: true }, ['Prepare 999 reports', ...safe.slice(1)]), 'summary numbers may come from the whole CV');
  const ar = structuredClone(master); ar.lang = 'ar';
  const arSafe = ['متابعة أعمال الخرسانات والتشطيبات في الموقع', 'الإشراف على مقاولي الباطن واستلام بنود الأعمال المنفذة',
    'إعداد التقارير اليومية عن سير العمل بالمشروع'];
  assert(validateSuggestion(ar, yearsGap, ['مهندس موقع بخبرة ٥ سنين', ...arSafe.slice(1)], 5.8));
  assert(!validateSuggestion(ar, yearsGap, ['مهندس موقع بخبرة ٥ سنين', 'إدارة فريق من ٥ مهندسين', arSafe[2]], 5));
  assert(!validateSuggestion(numberSource, yearsGap, ['Accountant with 5 years of experience', 'Prepare 999 invoices', safe[2]], 5));
  assert(validateSuggestion(numberSource, yearsGap, ['Accountant with 5 years of experience', 'Prepare 999 reports', safe[2]], 5));
  assert(validateSuggestion(ar, tasks, arSafe), 'a real Dec-10 model draft is accepted');
  for (const text of ['استخدام برنامج Primavera P6 في التخطيط', 'التنسيق مع شركة أوراسكوم', 'حاصل على شهادة PMP',
    'أفضل مهندس موقع', 'إدارة فريق من 20 عامل']) assert(!validateSuggestion(ar, tasks, [text, ...arSafe.slice(1)]), text);
  for (const gap of [tasks, { kind: 'summary', suggestion: true } as MasterGap]) {
    for (const text of ['جيد جدا', 'جيدجد', 'ممتاز', 'مقبول', 'تقدير جيد', 'تقدير عام جيد', 'تقدير ممتاز', 'تقدير مقبول'])
      assert(!validateSuggestion(ar, gap, [text, ...arSafe.slice(1)]), text);
    for (const text of ['إعداد التقارير المالية للشركة', 'إعداد تقارير الشركة', 'تقدير الكميات', 'متابعة شركة المقاولات', 'تنظيم مجموعة من الملفات',
      'إعداد التقارير للشركة ومتابعة الحسابات', 'تمثيل الشركة وعملائها في الموقع'])
      assert(validateSuggestion(ar, gap, [text, ...arSafe.slice(1)]), text);
    assert(validateSuggestion(master, gap, ['Prepare reports for the company', ...safe.slice(1)]));
    assert(validateSuggestion(master, gap, ['Prepare reports for companies in the group', ...safe.slice(1)]));
    assert(!validateSuggestion(ar, gap, ['التنسيق مع شركة أوراسكوم', ...arSafe.slice(1)]), 'unknown company names are rejected');
    const knownCompany = structuredClone(ar); knownCompany.clauses[0].text += ' اوراسكوم';
    assert(validateSuggestion(knownCompany, gap, ['التنسيق مع شركة أوراسكوم', ...arSafe.slice(1)]), 'company names use normalizeLoose source words');
    assert(!validateSuggestion(ar, gap, ['التنسيق مع مؤسسة أوراسكوم', ...arSafe.slice(1)]));
    assert(validateSuggestion(knownCompany, gap, ['التنسيق مع مؤسسة أوراسكوم', ...arSafe.slice(1)]));
  }
  const gradesSource = structuredClone(master); gradesSource.clauses[0].text += ' GPA CGPA';
  for (const grade of ['GPA', 'CGPA']) assert(!validateSuggestion(gradesSource, tasks, [`Review ${grade} records`, ...safe.slice(1)]));
  const provider = fakeProvider({ lines: safe });
  assert.deepEqual(await suggestMaster({ providers: [provider], readFile: async () => null }, master, tasks, 4), safe);
  assert.equal(provider.calls[0].label, 'sanad.master-suggest'); assert.equal(provider.calls[0].dataClass, 'customer');
  const failed = fakeProvider(THROW);
  assert.equal(await suggestMaster({ providers: [failed], readFile: async () => null }, master, tasks, 4), null);
  const summaryProvider = fakeProvider({ lines: ['Accountant', 'Accountant', 'Accountant'] });
  await suggestMaster({ providers: [summaryProvider], readFile: async () => null }, master, { kind: 'summary', suggestion: true }, 4);
  assert.equal(summaryProvider.calls[0].label, 'sanad.master-summary');

  // A/B: exact item id, answer-only evidence, translation without a language-question loop.
  const firstContact = await apply(master, { kind: 'contact' }, 'test@example.com');
  assert(firstContact.result.ok);
  const remaining = masterGaps(firstContact.result.master, yearsContext)[0];
  assert.equal(remaining.label, 'phone');
  assert.notEqual(gapKey(remaining), gapKey({ kind: 'contact' }));
  const secondContact = await apply(firstContact.result.master, remaining, '01012345678');
  assert(secondContact.result.ok && secondContact.result.master.sections.contact.phone);
  for (const kind of ['headline', 'name'] as const) {
    const late = await apply(firstContact.result.master, { kind }, '01012345678');
    assert(late.result.ok && late.result.master.sections.contact.phone);
    assert.equal(late.result.master.sections[kind], master.sections[kind]);
    assert(!(await apply(late.result.master, { kind }, 'test@example.com')).result.ok);
  }
  const multi = await apply(master, { kind: 'languages' }, 'English Fluent; French Basic', { ops:
    ['English', 'Fluent', 'French', 'Basic'].map((text, i) => ({ op: 'add', text,
      section: i % 2 ? 'languages.new.level' : 'languages.new.name', kind: i % 2 ? 'language_level' : 'language_name' })) });
  assert(multi.result.ok);
  const languageMaster = multi.result.master;
  assert.deepEqual(languageMaster.sections.languages.slice(-2).map(x => [x.name, x.level].map(id =>
    languageMaster.clauses.find(c => c.id === id)?.text)), [['English', 'Fluent'], ['French', 'Basic']]);
  const target = { kind: 'tasks', itemId: 'x1', label: 'Accountant' } as const;
  const own = await apply(master, target, 'Review records\nPrepare reports');
  assert(own.result.ok); assert.equal(own.provider.calls.length, 0);
  assert.equal(own.result.master.sections.experiences.find(x => x.id === 'x1')!.bullets.length, 2);
  assert.equal(own.result.master.sections.experiences.find(x => x.id === 'x3')!.bullets.length, 0, 'same title never selects another job');
  const accepted = await apply(master, { ...target, suggestion: true }, safe.join('\n'), undefined, safe);
  assert(accepted.result.ok);
  const approved = accepted.result.master.clauses.filter(c => c.origin === 'customer_approved');
  assert.equal(approved.length, 3); assert(approved.every(c => c.verbatim === null));
  assert(!accepted.result.master.reviewRequired); assert.deepEqual(validateMaster(accepted.result.master), []);
  const summaryGap: MasterGap = { kind: 'summary', suggestion: true };
  const summaryLines = ['Accountant with 5 years of experience', 'Review records', 'Prepare reports'];
  const withoutYears = await apply(master, summaryGap, summaryLines.join('\n'), undefined, summaryLines);
  assert(!withoutYears.result.ok);
  const withYears = await apply(master, summaryGap, summaryLines.join('\n'), undefined, summaryLines, 5);
  assert(withYears.result.ok);
  assert(withYears.result.master.sections.summary.some(id => withYears.result.ok && withYears.result.master.clauses
    .some(c => c.id === id && c.text === summaryLines[0] && c.origin === 'customer_approved')));
  const translatedProvider = fakeProvider((req: SanadStructuredRequest<unknown>) => {
    const verdict = syntheticFidelityVerdicts(req); if (verdict) return verdict;
    assert.equal(req.label, 'sanad.cv-translate'); assert.equal(req.dataClass, 'customer');
    const data = JSON.parse(req.user) as { clauses: { clauseId: string }[] };
    return { clauses: data.clauses.map(c => ({ clauseId: c.clauseId, text: 'Prepare reports' })) };
  });
  const arAnswer = 'إعداد التقارير';
  const translated = await applyInterviewCorrection({ providers: [translatedProvider], readFile: async () => null }, master,
    { gap: target, answer: arAnswer, text: `${interviewInstruction(target)}: ${arAnswer}` });
  assert(translated.ok); assert(!translated.languageAsk);
  assert.equal(translated.master.clauses.at(-1)?.text, 'Prepare reports');
  assert.equal(translated.master.clauses.at(-1)?.origin, 'customer_edit');
  const badProvider = fakeProvider((req: SanadStructuredRequest<unknown>) => ({ clauses: (JSON.parse(req.user) as { clauses: { clauseId: string }[] }).clauses
    .map(c => ({ clauseId: c.clauseId, text: 'Prepare 999 reports' })) }));
  const badTranslation = await applyInterviewCorrection({ providers: [badProvider], readFile: async () => null }, master,
    { gap: target, answer: arAnswer, text: `${interviewInstruction(target)}: ${arAnswer}` });
  // A translation the checks refuse spends an interview attempt; only a missing provider answer is an outage.
  assert(!badTranslation.ok && badTranslation.error === 'invalid_output', JSON.stringify(badTranslation));
  const silentProvider = fakeProvider(() => THROW);
  const silent = await applyInterviewCorrection({ providers: [silentProvider], readFile: async () => null }, master,
    { gap: target, answer: arAnswer, text: `${interviewInstruction(target)}: ${arAnswer}` });
  assert(!silent.ok && silent.error === 'unavailable', JSON.stringify(silent));
  const outside = await apply(master, { kind: 'education' }, 'Synthetic University', {
    ops: [{ op: 'add', section: 'skills', kind: 'skill', text: 'Synthetic University' }],
  }); assert(!outside.result.ok, 'model cannot redirect an interview answer');
  const invented = await apply(master, { kind: 'education' }, 'Synthetic University', {
    ops: [{ op: 'add', section: 'education', kind: 'edu_institution', text: 'Other University' }],
  }); assert(!invented.result.ok);
  for (const kind of ['courses', 'projects'] as const) {
    const answer = kind === 'courses' ? 'كورس Primavera P6 من مركز تدريب هندسي سنة 2022'
      : 'كمبوند النخيل السكني في 6 أكتوبر، 12 عمارة، إشراف على التنفيذ من الأساسات للتشطيبات';
    const fields = kind === 'courses'
      ? [['course_name', 'Primavera P6', 'Primavera P6'], ['course_provider', 'مركز تدريب هندسي', 'Engineering Training Center'], ['course_date', '2022', '2022']]
      : [['project_name', 'كمبوند النخيل السكني', 'Al Nakheel Residential Compound'],
        ['project_desc', 'في 6 أكتوبر، 12 عمارة، إشراف على التنفيذ من الأساسات للتشطيبات', 'In 6 October, 12 buildings, supervision of construction from foundations to finishes']];
    const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => {
      const verdict = syntheticFidelityVerdicts(req); if (verdict) return verdict;
      if (req.label === 'sanad.master-correct') return { ops: fields.map(([kind, text]) => ({ op: 'add', section: `${kind.startsWith('course') ? 'courses' : 'projects'}.new`, kind, text })) };
      assert.equal(req.label, 'sanad.cv-translate');
      return { clauses: JSON.parse(req.user).clauses.map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: fields.find(f => f[1] === c.text)![2] })) };
    });
    assert.equal(master.lang, 'en');
    const gap: MasterGap = { kind };
    const result = await applyInterviewCorrection({ providers: [provider], readFile: async () => null }, master,
      { gap, answer, text: `${interviewInstruction(gap)}: ${answer}` });
    assert(result.ok, `${kind}: ${JSON.stringify(result)}`);
    assert.deepEqual(validateMaster(result.master), []);
    for (const [kind, , text] of fields) assert(result.master.clauses.some(c => c.kind === kind && c.text === text && c.verbatim === true), text);
    assert(provider.calls.some(c => c.label === 'sanad.cv-translate')); assert(provider.calls.some(c => c.label === 'sanad.cv-translation-fidelity'));
  }
  {
    // Final test, Dec 16: «وإنجليزي» carries the conjunction; the model's «إنجليزي» failed twice as not_in_source.
    const answer = 'عربي لغة أم وإنجليزي جيد جدا';
    const fields = [['language_name', 'عربي', 'Arabic'], ['language_level', 'لغة أم', 'Native'],
      ['language_name', 'إنجليزي', 'English'], ['language_level', 'جيد جدا', 'Very good']];
    const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => {
      const verdict = syntheticFidelityVerdicts(req); if (verdict) return verdict;
      if (req.label === 'sanad.master-correct') return { ops: fields.map(([kind, text]) => ({ op: 'add', section: 'languages.new', kind, text })) };
      assert.equal(req.label, 'sanad.cv-translate');
      return { clauses: JSON.parse(req.user).clauses.map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: fields.find(f => f[1] === c.text)![2] })) };
    });
    const gap: MasterGap = { kind: 'languages' };
    const result = await applyInterviewCorrection({ providers: [provider], readFile: async () => null }, master,
      { gap, answer, text: `${interviewInstruction(gap)}: ${answer}` });
    assert(result.ok, `languages: ${JSON.stringify(result)}`);
    assert.deepEqual(validateMaster(result.master), []);
    const added = result.master.sections.languages.slice(-2).map(x => [x.name, x.level].map(id => result.master.clauses.find(c => c.id === id)?.text));
    assert.deepEqual(added, [['Arabic', 'Native'], ['English', 'Very good']]);
    // The separated reading never lends a word the answer does not have.
    const invented = await apply(master, gap, answer, { ops: [{ op: 'add', section: 'languages.new', kind: 'language_name', text: 'فرنسي' }] });
    assert(!invented.result.ok, 'a language absent from the answer is still rejected');
  }
  {
    // Final test, Dec 16: «مبتدئ» as a level is "Beginner"; the junior-only qualifier table refused it as dropped.
    const answer = 'العربية: اللغة الأم، الإنجليزية: جيد جدا، والفرنسية مبتدئ';
    const fields = [['language_name', 'العربية', 'Arabic'], ['language_level', 'اللغة الأم', 'Native language'],
      ['language_name', 'الإنجليزية', 'English'], ['language_level', 'جيد جدا', 'Very good'],
      ['language_name', 'الفرنسية', 'French'], ['language_level', 'مبتدئ', 'Beginner']];
    const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => {
      const verdict = syntheticFidelityVerdicts(req); if (verdict) return verdict;
      if (req.label === 'sanad.master-correct') return { ops: fields.map(([kind, text]) => ({ op: 'add', section: 'languages.new', kind, text })) };
      return { clauses: JSON.parse(req.user).clauses.map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: fields.find(f => f[1] === c.text)![2] })) };
    });
    const gap: MasterGap = { kind: 'languages' };
    const result = await applyInterviewCorrection({ providers: [provider], readFile: async () => null }, master,
      { gap, answer, text: `${interviewInstruction(gap)}: ${answer}` });
    assert(result.ok, `beginner level: ${JSON.stringify(result)}`);
    const added = result.master.sections.languages.slice(-3).map(x => [x.name, x.level].map(id => result.master.clauses.find(c => c.id === id)?.text));
    assert.deepEqual(added, [['Arabic', 'Native language'], ['English', 'Very good'], ['French', 'Beginner']]);
    assert.deepEqual(checkTranslatedClause({ kind: 'language_level', text: 'مبتدئ' }, 'Fluent', 'en'), ['qualifier_missing'],
      'dropping the beginner level is still refused');
  }
  const partialCert = await apply(master, { kind: 'courses' }, 'CMA in progress', {
    ops: [{ op: 'add', section: 'certifications.new.name', kind: 'cert_name', text: 'CMA' }],
  });
  assert(!partialCert.result.ok);
  const inventedCourse = await apply(master, { kind: 'courses' }, 'كورس Primavera P6 من مركز تدريب هندسي سنة 2022', {
    ops: [{ op: 'add', section: 'courses.new', kind: 'course_name', text: 'AutoCAD' }],
  }); assert(!inventedCourse.result.ok, 'a course name absent from the answer is rejected');
  assert.equal(inventedCourse.provider.calls.length, 1, 'invented evidence is rejected before translation');

  // C: compact languages, exact section order, joined-field provenance and single PDF occurrence.
  const mappedMaster = await fixtureMaster();
  for (const lang of ['ar', 'en'] as const) {
    const mapping = masterToCvV2(mappedMaster, { lang, years: 4 });
    const blocks = mapping.document.blocks;
    assert.deepEqual(blocks.map(b => b.id === 'master-skills' ? 'skills' : b.id === 'master-languages' ? 'languages'
      : b.id === 'master-links' ? 'links' : b.id === 'master-courses' ? 'courses' : b.type),
    ['header', 'summary', 'experience', 'education', 'certifications', 'courses', 'skills', 'languages', 'projects',
      ...(mappedMaster.sections.contact.links.length ? ['links'] : [])]);
    assert(!blocks.some(b => b.type === 'languages'));
    const index = blocks.findIndex(b => b.id === 'master-languages'), block = blocks[index];
    const expected = mappedMaster.sections.languages.map(x => mappedMaster.clauses.find(c => c.id === x.name)!.text
      + (x.level ? ` (${mappedMaster.clauses.find(c => c.id === x.level)!.text})` : '')).join(lang === 'ar' ? '، ' : ', ');
    assert.equal(block.customContent?.[lang], expected);
    const field = printedFields(mappedMaster, mappedMaster.sections, lang).find(f => f.path === `document.blocks.${index}.customContent.${lang}`)!;
    assert.equal(printedFieldText(field, id => mappedMaster.clauses.find(c => c.id === id)!.text), expected);
    assert.deepEqual(field.clauseIds, mappedMaster.sections.languages.flatMap(x => [x.name, ...(x.level ? [x.level] : [])]));
    const selection = tailorFromMaster(mappedMaster, validationBrief(), { years: 4 });
    assert(validateTailoredCv({ master: mappedMaster, selection, lang }).ok);
    const printed = expectedPrintedStrings(mappedMaster, selection, lang);
    for (const x of selection.sections.languages) for (const id of [x.name, x.level].filter(Boolean)) {
      const value = mappedMaster.clauses.find(c => c.id === id)!.text;
      assert.equal(printed.filter(t => t === value).length, 1);
    }
  }
  const approvedSelection = tailorFromMaster(accepted.result.master, validationBrief(), { years: 4 });
  assert(validateTailoredCv({ master: accepted.result.master, selection: approvedSelection, lang: 'en' }).ok,
    'customer-approved lines remain valid provenance through tailoring and PDF expectations');
  assert(expectedPrintedStrings(accepted.result.master, approvedSelection, 'en').includes(safe[0]));
  assert(validateModelPiece({ text: safe[0], cites: [approved[0].id], lang: 'en', ok: false, violations: [] },
    { master: accepted.result.master, selection: approvedSelection, brief: validationBrief(), lang: 'en',
      kind: 'bullet', clauseId: approved[0].id }).ok, 'model layer can cite customer-approved responsibilities');

  // D: missing-core gate is independent of the broader interview checklist.
  assert.deepEqual(missingCore(thin()), ['headline', 'contact', 'summary', 'education', 'skills']);
  assert.deepEqual(missingCore(full), []);
  const unnamed = thin(); unnamed.sections.name = null;
  assert(missingCore(unnamed).includes('name'));
  console.log('✓ Sanad interview gaps, suggestions, answer evidence, translation, provenance and PDF mapping');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
