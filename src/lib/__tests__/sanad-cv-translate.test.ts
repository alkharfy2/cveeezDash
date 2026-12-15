import './sanad-test-guard';
import { syntheticFidelityVerdicts } from './sanad-translation-fidelity-helpers';
import assert from 'node:assert/strict';
import { memoryCvDb } from './sanad-cv-model-fakes';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { finishMaster } from '../sanad/cv/master';
import { fakeProvider } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { TRANSLATION_REPAIR_INTERVAL_MS, checkTranslatedClause, requestMasterTranslation, reviewMasterTranslation, approvedMasterTranslations,
  ensureMasterTranslation, SANAD_AUTO_TRANSLATION_REVIEWER, TRANSLATION_PROMPT_VERSION, translationRepairAttempts, type MasterTranslation } from '../sanad/cv/translate';
import { scanClaimTokens, scanText } from '../sanad/cv/claim-scan';
import { clauseNeedsTranslation } from '../sanad/cv/clause-language';
import { checkTranslationFidelity } from '../sanad/cv/translation-fidelity';
import type { MasterDoc } from '../sanad/cv/store';
import type { ClauseLang } from '../sanad/cv/types';
import { tailorFromMaster, refreshSelection } from '../sanad/cv/tailor-code';
import { validationBrief } from './sanad-cv-validation-helpers';
import { validateTailoredCv, expectedPrintedStrings } from '../sanad/cv/validate-cv';
import { runModelLayer, MODEL_LAYER_PROMPT_VERSION } from '../sanad/cv/model-layer';
import { attachModelPieces } from '../sanad/cv/model-piece';

const gluedSkillClauses = [
  { kind: 'summary', source: 'محاسب بخبرة 5 سنين في المحاسبة العامة والتقارير المالية والتسويات البنكية، بشتغل على Excel وSAP، ومهتم بتطوير التقارير الشهرية للإدارة.',
    target: 'Accountant with 5 years of experience in general accounting, financial reporting, and bank reconciliations, working with Excel and SAP, and interested in developing monthly reports for management.' },
  { kind: 'exp_bullet', source: 'إعداد التقارير المالية الشهرية للإدارة باستخدام Excel وPower BI.',
    target: 'Preparing monthly financial reports for management using Excel and Power BI.' },
] as const;

function gluedLatinSkillTranslationChecks() {
  for (const { kind, source, target } of gluedSkillClauses) {
    assert.deepEqual(checkTranslatedClause({ kind, text: source }, target, 'en'), [], `faithful production ${kind}`);
  }
  for (const text of ['بشتغل على Excel وSAP', 'بشتغل على Excel و SAP']) {
    assert.deepEqual(checkTranslatedClause({ kind: 'summary', text }, 'working with Excel and SAP', 'en'), [], text);
  }
  assert.deepEqual(checkTranslatedClause({ kind: 'summary', text: 'Excel وSAP' }, 'Excel, SAP and Oracle', 'en'),
    ['new_skill'], 'genuinely added Oracle still fails');
  console.log('✓ gluedLatinSkillTranslationChecks: real summary/experience clauses, spaced control and added Oracle');
}

function gluedClaimIdentifierOffsets() {
  const text = 'استخدمت وSAP، بExcel وPower BI لAutoCAD وحصلت على وPMP بCMA';
  const identifiers = scanClaimTokens(text).filter(t => t.kind === 'skill' || t.kind === 'cert');
  assert.deepEqual(identifiers.map(t => [t.kind, t.token, scanText(text).slice(t.start, t.end)]), [
    ['skill', 'sap', 'SAP'], ['skill', 'excel', 'Excel'], ['skill', 'power_bi', 'Power BI'], ['skill', 'autocad', 'AutoCAD'],
    ['cert', 'pmp', 'PMP'], ['cert', 'cma', 'CMA'],
  ], 'glued skill/certificate identifiers retain precise Latin spans');
  console.log('✓ gluedClaimIdentifierOffsets: glued skill/certificate ids retain precise Latin spans');
}

async function main() {
  const clean: [string, string, ClauseLang][] = [
    ['راجعت الملفات', 'Reviewed files', 'en'],
    ['أعددت التقارير', 'Prepared reports', 'en'],
    ['محاسب أول', 'Senior accountant', 'en'],
    ['مدير', 'Manager', 'en'],
    ['مشرف', 'Supervisor', 'en'],
    ['مدير عام', 'Director', 'en'],
    ['باقات من 350 إلى 1000 جنيه', 'packages from 350 to 1,000 EGP', 'en'],
    ['باقات من 350 إلى 1,000 جنيه', 'packages from 350 to 1000 EGP', 'en'],
    ['بلغت ١٠٬٠٠٠٬٠٠٠', 'Reached 10,000,000', 'en'],
    ['بلغت 10000000', 'Reached 10,000,000', 'en'],
    ['بلغت 1000٪', 'Reached 1,000%', 'en'],
    ['بلغت ١٬٠٠٠٪', 'Reached 1000%', 'en'],
    ['بلغت 1,5', 'Reached 1,5', 'en'],
    ['معيد سابق', 'Former Teaching Assistant', 'en'],
    ['محاسب', 'Junior Accountant', 'en'],
    ['قيادة فريق من المطورين ومشرفي المبيعات والمساعدين التنفيذيين', 'led a team of developers, sales supervisors and executive assistants', 'en'],
    ['تسجيل بيانات الرواتب الشهرية', 'recorded monthly payroll data', 'en'],
    ['بكالوريوس', 'Bachelor', 'en'],
    ['ماجستير', 'Master', 'en'],
    ['راجعت ٢٠٢٠ و٢٠٢١', 'Reviewed 2021 and 2020', 'en'],
    ['عملت باستخدام Excel', 'Worked with Excel', 'en'],
    ['راسل a@example.com', 'Email a@example.com', 'en'],
    ['اتصل +20 100 000 0000', 'Call +20 100 000 0000', 'en'],
    ['رابط https://example.com/cv', 'Link https://example.com/cv', 'en'],
    ['Reviewed files', 'راجعت الملفات', 'ar'],
    ['Prepared reports', 'أعددت التقارير', 'ar'],
    ['Well-organized accountant', 'محاسب منظم', 'ar'],
    ['Has a driving license', 'لديه رخصة قيادة', 'ar'],
    ['Reviewed payroll and tax reports', 'راجعت تقارير المرتبات والضرائب', 'ar'],
    ['Worked with Excel and Power BI', 'عملت باستخدام Excel وPower BI', 'ar'],
    ['Assistant accountant', 'مساعد محاسب', 'ar'],
    ['Junior accountant', 'محاسب مبتدئ', 'ar'],
    ['مساعد محاسب', 'Assistant accountant', 'en'],
    ['محاسب مبتدئ', 'Junior accountant', 'en'],
    ['Expert accountant', 'محاسب خبير', 'ar'],
    ['Specialist accountant', 'محاسب متخصص', 'ar'],
    ['أخصائي محاسبة', 'Accounting specialist', 'en'],
    ['Senior accountant', 'محاسب أول (Senior accountant)', 'ar'],
    ['Manager', 'مدير (Manager)', 'ar'],
    ['Supervisor', 'مشرف (Supervisor)', 'ar'],
    ['Director', 'مدير عام (Director)', 'ar'],
    ['Bachelor', 'بكالوريوس (Bachelor)', 'ar'],
    ['Master', 'ماجستير (Master)', 'ar'],
  ];
  for (const [source, text, lang] of clean) assert.deepEqual(checkTranslatedClause({ text: source, kind: 'summary' }, text, lang), [], source);
  for (const [forms, target] of [
    [['مشرفي', 'مشرفين', 'مشرفون', 'ومشرفي'], 'supervisors'],
    [['مديري', 'مديرين', 'مدراء'], 'managers'],
    [['مساعدي', 'مساعدين', 'مساعدون', 'والمساعدين'], 'assistants'],
    [['خبراء'], 'experts'],
    [['أخصائيين', 'أخصائيون', 'متخصصين', 'متخصصون', 'اختصاصيين'], 'specialists'],
    [['مسؤولي', 'مسؤولين', 'مسئولين'], 'responsible'],
    [['رؤساء'], 'heads'], [['قادة'], 'leaders'],
  ] as const) for (const source of forms) {
    assert.deepEqual(checkTranslatedClause({ text: source, kind: 'summary' }, target, 'en'), [], source);
    if (target === 'assistants') assert(checkTranslatedClause({ text: source, kind: 'summary' }, 'Accountants', 'en').includes('qualifier_missing'), source);
  }
  for (const [terms, target] of [
    [['رواتب', 'مرتبات', 'أجور', 'وبالرواتب'], 'payroll'],
    [['ضرائب', 'ضريبة', 'ضريبي', 'وبالضرائب'], 'tax'], [['القيمة المضافة', 'وبالقيمة المضافة'], 'VAT'],
    [['مخزون', 'مخازن', 'جرد', 'وبالمخزون'], 'inventory'],
    [['الفاتورة الإلكترونية', 'الفواتير الإلكترونية', 'وبالفواتير الإلكترونية'], 'electronic invoicing'],
    [['معايير التقارير المالية الدولية'], 'IFRS'], [['معايير المحاسبة المصرية'], 'Egyptian accounting standards'],
    [['نمذجة معلومات البناء'], 'BIM'], [['تكييف', 'التكييف والتهوية'], 'HVAC'],
    [['مكافحة الحريق', 'إطفاء'], 'fire fighting'],
  ] as const) for (const text of terms) assert.deepEqual(checkTranslatedClause({ text, kind: 'summary' }, target, 'en'), [], text);
  const bad: [string, string, ClauseLang, string][] = [
    ['بلغت 1000', 'Reached 10,000', 'en', 'digits_changed'],
    ['بلغت 15', 'Reached 1,5', 'en', 'digits_changed'],
    ['بلغت 1234', 'Reached 1,2345', 'en', 'digits_changed'],
    ['بلغت 1000٪', 'Reached 10,000%', 'en', 'percent_changed'],
    ['راجعت الملفات', 'Reviewed payroll data', 'en', 'new_skill'],
    ['محاسب', 'Accounting Manager', 'en', 'seniority_upgrade'],
    ['محاسب مساعد', 'Accountant', 'en', 'qualifier_missing'],
    ['مدير', 'Director', 'en', 'seniority_upgrade'],
    ['عملت ٢٠٢٠', 'Worked 2021', 'en', 'digits_changed'],
    ['عملت 12', 'Worked 21', 'en', 'digits_changed'],
    ['عملت 2 و2', 'Worked 2', 'en', 'digits_changed'],
    ['عملت', 'Worked 99', 'en', 'digits_changed'],
    ['راسل a@example.com', 'Email b@example.com', 'en', 'contacts_changed'],
    ['اتصل +20 100 000 0000', 'Call +20 100 000 0001', 'en', 'contacts_changed'],
    ['رابط https://example.com/a', 'Link https://example.com/b', 'en', 'contacts_changed'],
    ['رابط https://example.com/10000000', 'Link https://example.com/10,000,000', 'en', 'contacts_changed'],
    ['اتصل +20 100 000 0000', 'Call +201000000000', 'en', 'contacts_changed'],
    ['عملت باستخدام Excel', 'Worked with spreadsheets', 'en', 'latin_token_missing'],
    ['عملت باستخدام AutoCAD', 'Worked with Autocad', 'en', 'latin_token_missing'],
    ['Worked with Excel', 'عملت باستخدام جداول البيانات', 'ar', 'latin_token_missing'],
    ['Worked with Power BI', 'عملت في التقارير', 'ar', 'latin_token_missing'],
    ['Earned PMP', 'حصلت على شهادة', 'ar', 'latin_token_missing'],
    ['Reviewed SQL reports', 'راجعت التقارير', 'ar', 'latin_token_missing'],
    ['Used WidgetX-2', 'استخدمت أداة إصدار 2', 'ar', 'latin_token_missing'],
    ['راجعت الملفات', 'Reviewed AutoCAD files', 'en', 'new_skill'],
    ['راجعت الملفات', 'Reviewed PMP files', 'en', 'new_certificate'],
    ['محاسب', 'Senior accountant', 'en', 'seniority_upgrade'],
    ['محاسب', 'Manager accountant', 'en', 'seniority_upgrade'],
    ['محاسب', 'Supervisor accountant', 'en', 'seniority_upgrade'],
    ['مساعد محاسب', 'Accountant', 'en', 'qualifier_missing'],
    ['محاسب مبتدئ', 'Accountant', 'en', 'qualifier_missing'],
    ['Assistant accountant', 'محاسب', 'ar', 'qualifier_missing'],
    ['Junior accountant', 'محاسب', 'ar', 'qualifier_missing'],
    ['محاسب', 'Expert accountant', 'en', 'seniority_upgrade'],
    ['محاسب', 'Specialist accountant', 'en', 'seniority_upgrade'],
    ['Accountant', 'محاسب خبير', 'ar', 'seniority_upgrade'],
    ['Accountant', 'أخصائي محاسبة', 'ar', 'seniority_upgrade'],
    ['محاسب', 'Bachelor accountant', 'en', 'degree_upgrade'],
    ['محاسب', 'Master accountant', 'en', 'degree_upgrade'],
    ['محاسب', 'PhD accountant', 'en', 'degree_upgrade'],
    ['Accountant', 'محاسب كبير (Accountant)', 'ar', 'seniority_upgrade'],
    ['Accountant', 'بكالوريوس محاسب (Accountant)', 'ar', 'degree_upgrade'],
    ['محاسب', 'محاسب', 'en', 'wrong_language'],
    ['محاسب', '', 'en', 'empty_translation'],
    ['محاسب', 'Accountant\u200b', 'en', 'unsafe_text'],
  ];
  for (const [source, text, lang, code] of bad) assert(checkTranslatedClause({ text: source, kind: 'summary' }, text, lang).includes(code), `${source}/${code}`);
  for (const kind of ['name', 'exp_company', 'edu_institution', 'cert_issuer', 'course_provider', 'activity_organization', 'project_name'] as const) {
    assert(checkTranslatedClause({ text: 'Synthetic Person', kind }, 'شخص افتراضي', 'ar').includes('latin_token_missing'), `omitted name/${kind}`);
    assert.deepEqual(checkTranslatedClause({ text: 'Synthetic Person', kind }, 'شخص افتراضي (Synthetic Person)', 'ar'), [], `retained name/${kind}`);
  }
  // A8: digits are unchanged, only their percentage/unit roles are swapped.
  assert.deepEqual(checkTranslatedClause({ kind: 'summary', text: 'خفضت التكاليف 10٪ خلال 2 سنة' }, 'Reduced costs 10% over 2 years.', 'en'), []);
  assert.deepEqual(checkTranslatedClause({ kind: 'summary', text: 'خفضت التكاليف 10٪ خلال 2 سنة' }, 'Reduced costs 2% over 10 years.', 'en'), ['percent_changed']);
  assert.deepEqual(checkTranslatedClause({ kind: 'summary', text: 'خفضت ١٠٪ و١٠٪ خلال 2 سنة' }, 'Reduced 10% and 10 over 2 years.', 'en'), ['percent_changed']);
  for (const control of ['\u00ad', '\u061c']) assert(checkTranslatedClause({ kind: 'summary', text: 'محاسب' }, `Accountant${control}`, 'en').includes('unsafe_text'), 'A1-shared-translation-invisibles');
  const raw = { ...structuredClone(MASTER_CV_FIXTURES[3].golden), name: 'شخص افتراضي', headline: 'محاسب', summary: ['راجعت الملفات'],
    activities: [{ name: 'سفير طلابي', organization: 'النادي الخيالي', date: '2023' }],
    experiences: [], education: [], certifications: [], courses: [], skills: [], languages: [], projects: [],
    contact: { email: 'synthetic@example.com', phone: '+20 100 000 0000', location: null, links: [] } };
  const extracted = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'fixture' }, JSON.stringify(raw), true);
  assert(extracted.ok); const master = extracted.master;
  const stored = { current: master, subjectId: 'synthetic-subject', translations: {} };
  const mem = memoryCvDb({ 'sanad_cv_masters/translate': stored }), { db } = mem;
  const values: Record<string, string> = { 'شخص افتراضي': 'Synthetic Person', 'محاسب': 'Accountant', 'راجعت الملفات': 'Reviewed files',
    'سفير طلابي': 'Student Ambassador', 'النادي الخيالي': 'Imaginary Club' };
  const p = fakeProvider((req: SanadStructuredRequest<unknown>) => ({ clauses: JSON.parse(req.user).clauses.map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: values[c.text] })) }));
  const args = { convId: 'translate', lang: 'en' as const };
  const requested = await requestMasterTranslation({ db, providers: [p], clock: () => 100 }, args); assert(requested.ok);
  assert.equal(requested.translation.status, 'pending_review'); assert.equal(p.calls.length, 1); assert.equal(p.calls[0].dataClass, 'customer');
  assert(p.calls[0].jsonSchema); assert(Object.values(requested.translation.clauses).every(c => !c.checks.length));
  assert.deepEqual(approvedMasterTranslations(mem.docs.get('sanad_cv_masters/translate') as unknown as MasterDoc, 'en'), {});
  assert.deepEqual(await requestMasterTranslation({ db, providers: [p] }, args), requested); assert.equal(p.calls.length, 1);
  const summaryId = master.sections.summary[0];
  const invalidEdit = await reviewMasterTranslation(db, { ...args, masterHash: master.hash, decision: 'approve', by: 'admin-fixture',
    edits: { [summaryId]: 'Reviewed 999 files' } });
  assert(!invalidEdit.ok && invalidEdit.error === 'translation_checks_failed');
  const docAfterFailure = mem.docs.get('sanad_cv_masters/translate') as unknown as MasterDoc;
  assert(docAfterFailure.translations?.en?.clauses[summaryId].checks.includes('digits_changed'));
  assert.equal(docAfterFailure.translations!.en!.status, 'pending_review');
  const reviewed = await reviewMasterTranslation(db, { ...args, masterHash: master.hash, decision: 'approve', by: 'admin-fixture',
    edits: { [summaryId]: values['راجعت الملفات'] }, nowMs: 123 });
  assert(reviewed.ok); assert.equal(reviewed.translation.status, 'approved');
  assert.equal(reviewed.translation.reviewedAtMs, 123, 'review uses injected timestamp');
  const approvedDoc = mem.docs.get('sanad_cv_masters/translate') as unknown as MasterDoc;
  const translations = approvedMasterTranslations(approvedDoc, 'en'); assert.equal(translations[summaryId].text, 'Reviewed files');
  const selection = tailorFromMaster(master, { ...validationBrief(), language: 'en' }, { years: 1 });
  assert(selection.needsTranslation.length); assert(validateTailoredCv({ master, selection, lang: 'en', approvedTranslations: translations }).ok);
  assert(expectedPrintedStrings(master, selection, 'en', translations).includes('Reviewed files'));
  const activity = master.sections.activities[0];
  assert.equal(translations[activity.name].text, 'Student Ambassador');
  assert.equal(translations[activity.organization!].text, 'Imaginary Club');
  assert(expectedPrintedStrings(master, selection, 'en', translations).includes('Student Ambassador'));
  const translatedPiece = { text: 'Reviewed files.', cites: [summaryId] }, modelProvider = fakeProvider({ summary: { sentences: [translatedPiece] }, bullets: [], whyMe: translatedPiece });
  const modelResult = await runModelLayer({ db, providers: [modelProvider], modelLayerEnabled: true }, {
    master, selection, lang: 'en', brief: validationBrief(), approvedTranslations: translations,
  });
  assert(modelResult.summary?.ok); assert(modelResult.whyMe?.ok);
  assert(JSON.parse(modelProvider.calls[0].user).clauses.some((c: { text: string }) => c.text === 'Reviewed files'));
  const modelSelection = attachModelPieces(selection, { ...modelResult, promptVersion: MODEL_LAYER_PROMPT_VERSION }, master, validationBrief(), translations);
  assert(validateTailoredCv({ master, selection: modelSelection, lang: 'en', approvedTranslations: translations }).ok);
  assert(!validateTailoredCv({ master, selection: modelSelection, lang: 'en' }).ok, 'unapproved words never grant model coverage');
  const changed = structuredClone(master); changed.clauses[0].text = 'شخص افتراضي جديد'; changed.version++; finishMaster(changed);
  approvedDoc.current = changed; mem.docs.set('sanad_cv_masters/translate', approvedDoc as unknown as Record<string, unknown>);
  assert.deepEqual(approvedMasterTranslations(approvedDoc, 'en'), {});
  const stale = await reviewMasterTranslation(db, { ...args, masterHash: master.hash, decision: 'approve', by: 'admin-fixture' });
  assert(!stale.ok && stale.error === 'stale_hash');
  const missing = await requestMasterTranslation({ db, providers: [fakeProvider({ clauses: [] })] }, args);
  assert(!missing.ok && missing.error === 'translation_clause_mismatch');
  // Review round 2, S1#9: a malformed answer starts a cooldown before another paid attempt.
  const cooling = await requestMasterTranslation({ db, env: {} }, args); assert(!cooling.ok && cooling.error === 'translation_cooldown');
  const later = () => Date.now() + TRANSLATION_REPAIR_INTERVAL_MS + 1;
  const unavailable = await requestMasterTranslation({ db, env: {}, clock: later }, args); assert(!unavailable.ok && unavailable.error === 'no_provider');
  // Rejection does not retranslate this master: the reviewer can edit the stored text.
  mem.docs.set('sanad_cv_masters/translate', stored);
  const pending = await requestMasterTranslation({ db, providers: [p] }, args); assert(pending.ok);
  const rejected = await reviewMasterTranslation(db, { ...args, masterHash: master.hash, decision: 'reject', by: 'admin-fixture' });
  assert(rejected.ok && rejected.translation.status === 'rejected');
  const calls = p.calls.length; assert((await requestMasterTranslation({ db, providers: [p] }, args)).ok); assert.equal(p.calls.length, calls);
  const neutral = master.clauses.find(c => c.kind === 'phone')!; assert(!clauseNeedsTranslation(neutral, 'ar'));
  const tool = { ...neutral, kind: 'skill' as const, text: 'AutoCAD', lang: 'en' as const };
  assert(!clauseNeedsTranslation(tool, 'ar'));
  for (const text of ['Primavera P6', 'MS Word', 'Microsoft Office 365', 'Power BI']) assert(!clauseNeedsTranslation({ ...tool, text }, 'ar'), text);
  for (const text of ['Quantity Surveying', 'I use AutoCAD daily', 'I Use AutoCAD', 'Use AutoCAD daily'])
    assert(clauseNeedsTranslation({ ...tool, text }, 'ar'), text);
  selection.lang = 'ar'; refreshSelection(selection, master); assert(!selection.needsTranslation.includes(neutral.id));
  // Ordinary English prose needs no parenthetical English to pass bilingual approval.
  const englishRaw = { ...raw, name: 'Synthetic Person', headline: 'Accountant', summary: ['Reviewed files'],
    activities: [{ name: 'Student Ambassador', organization: 'Imaginary Club', date: '2023' }] };
  const english = masterFromRaw(englishRaw, { kinds: ['text'], textLayer: true, promptVersion: 'fixture' }, JSON.stringify(englishRaw), true);
  assert(english.ok);
  const literalRaw = { ...englishRaw, headline: null, activities: [], skills: ['Primavera P6', 'MS Word'] };
  const literal = masterFromRaw(literalRaw, { kinds: ['text'], textLayer: true, promptVersion: 'fixture' }, JSON.stringify(literalRaw), true);
  assert(literal.ok); assert.equal(literal.master.lang, 'en');
  const literalSummary = literal.master.clauses.find(c => c.kind === 'summary')!;
  const cachedFidelity = await checkTranslationFidelity({ providers: [fakeProvider(syntheticFidelityVerdicts)] },
    [{ source: literalSummary, text: 'راجعت الملفات' }]);
  const literalTranslation: MasterTranslation = { masterHash: literal.master.hash, promptVersion: TRANSLATION_PROMPT_VERSION,
    clauses: { ...Object.fromEntries(literal.master.sections.skills.map((id, i) => [id, { text: ['برنامج بريمافيرا P6', 'مايكروسوفت وورد'][i], checks: ['latin_token_missing'] }])),
      [literalSummary.id]: { text: 'راجعت الملفات', checks: [], fidelity: cachedFidelity[literalSummary.id] } },
    status: 'pending_review', reviewedBy: SANAD_AUTO_TRANSLATION_REVIEWER, reviewedAtMs: 100, createdAtMs: 99,
    repairAttempts: [1, 2, 3].map(atMs => ({ atMs, provider: null })) };
  const literalDb = memoryCvDb({ 'sanad_cv_masters/literal': {
    current: literal.master, subjectId: 'synthetic-subject', translations: { ar: literalTranslation },
  } });
  const noModel = fakeProvider(() => { throw new Error('literal skills need no model'); });
  assert.deepEqual(await ensureMasterTranslation({ db: literalDb.db, providers: [noModel], clock: () => 200 }, { convId: 'literal', lang: 'ar' }),
    { approved: true, outcome: 'auto_approved_recheck' });
  const literalDoc = literalDb.docs.get('sanad_cv_masters/literal') as unknown as MasterDoc;
  assert.equal(literalDoc.translations!.ar!.status, 'approved');
  assert.deepEqual(Object.keys(literalDoc.translations!.ar!.clauses), [literalSummary.id]);
  const withObsolete = { ...literalDoc, translations: { ar: { ...literalTranslation, status: 'approved' as const } } };
  assert.deepEqual(approvedMasterTranslations(literalDoc, 'ar'), approvedMasterTranslations(withObsolete, 'ar'));
  assert.equal(approvedMasterTranslations(literalDoc, 'ar')[literalSummary.id].text, 'راجعت الملفات'); assert.equal(noModel.calls.length, 0);
  const beforeNoop = structuredClone(literalDoc);
  assert((await reviewMasterTranslation(literalDb.db, { convId: 'literal', lang: 'ar', masterHash: literal.master.hash,
    decision: 'approve', by: SANAD_AUTO_TRANSLATION_REVIEWER, nowMs: 300 }, { providers: [noModel] })).ok);
  assert.deepEqual(literalDb.docs.get('sanad_cv_masters/literal'), beforeNoop, 'identical automatic reviews do not write a new timestamp');
  const failedLiteral = structuredClone(literalDoc), failedTranslation = failedLiteral.translations!.ar!;
  failedTranslation.status = 'pending_review';
  failedTranslation.clauses[literalSummary.id] = { text: 'راجعت الملفات 99', checks: ['digits_changed'] };
  literalDb.docs.set('sanad_cv_masters/literal', failedLiteral as unknown as Record<string, unknown>);
  const failedBefore = structuredClone(failedLiteral);
  const failedReview = await reviewMasterTranslation(literalDb.db, { convId: 'literal', lang: 'ar', masterHash: literal.master.hash,
    decision: 'approve', by: SANAD_AUTO_TRANSLATION_REVIEWER, nowMs: 400 }, { providers: [noModel] });
  assert(!failedReview.ok && failedReview.error === 'translation_checks_failed');
  assert.deepEqual(literalDb.docs.get('sanad_cv_masters/literal'), failedBefore, 'identical failed automatic reviews never churn the master');
  assert.deepEqual(await ensureMasterTranslation({ db: literalDb.db, providers: [noModel], clock: () => 500 }, { convId: 'literal', lang: 'ar' }),
    { approved: false, outcome: 'checks_failed' });
  assert.deepEqual(literalDb.docs.get('sanad_cv_masters/literal'), failedBefore); assert.equal(noModel.calls.length, 0);
  mem.docs.set('sanad_cv_masters/translate-ar', { current: english.master, subjectId: 'synthetic-subject', translations: {} });
  const arabicValues: Record<string, string> = { 'Synthetic Person': 'شخص افتراضي (Synthetic Person)', Accountant: 'محاسب', 'Reviewed files': 'راجعت الملفات',
    'Student Ambassador': 'سفير طلابي', 'Imaginary Club': 'النادي الخيالي (Imaginary Club)' };
  const arabicProvider = fakeProvider((req: SanadStructuredRequest<unknown>) => ({ clauses: JSON.parse(req.user).clauses.map((c: { clauseId: string; text: string }) => ({ clauseId: c.clauseId, text: arabicValues[c.text] })) }));
  const arabicArgs = { convId: 'translate-ar', lang: 'ar' as const };
  const arabicRequest = await requestMasterTranslation({ db, providers: [arabicProvider], clock: () => 200 }, arabicArgs);
  assert(arabicRequest.ok); assert(Object.values(arabicRequest.translation.clauses).every(c => !c.checks.length));
  const arabicReview = await reviewMasterTranslation(db, { ...arabicArgs, masterHash: english.master.hash, decision: 'approve', by: 'admin-fixture', nowMs: 201 });
  assert(arabicReview.ok && arabicReview.translation.status === 'approved', 'ordinary English prose can be approved in Arabic');
  const arabicApproved = approvedMasterTranslations(mem.docs.get('sanad_cv_masters/translate-ar') as unknown as MasterDoc, 'ar');
  assert.equal(arabicApproved[english.master.sections.summary[0]].text, 'راجعت الملفات');
  assert.equal(arabicApproved[english.master.sections.activities[0].name].text, 'سفير طلابي');
  const arabicSelection = tailorFromMaster(english.master, { ...validationBrief(), language: 'ar' }, { years: 1 });
  arabicSelection.lang = 'ar'; refreshSelection(arabicSelection, english.master);
  assert(validateTailoredCv({ master: english.master, selection: arabicSelection, lang: 'ar', approvedTranslations: arabicApproved }).ok);
  assert(expectedPrintedStrings(english.master, arabicSelection, 'ar', arabicApproved).includes('سفير طلابي'));
  gluedLatinSkillTranslationChecks();
  gluedClaimIdentifierOffsets();
  // A spent repair must not prevent rechecking stored failures with today's checker.
  const stuckRaw = { ...raw, name: 'Synthetic Person', headline: 'Accountant',
    summary: [gluedSkillClauses[0].source], activities: [] };
  const stuckMaster = masterFromRaw(stuckRaw, { kinds: ['text'], textLayer: true, promptVersion: 'fixture' }, JSON.stringify(stuckRaw), true);
  assert(stuckMaster.ok);
  const stuckSummaryId = stuckMaster.master.sections.summary[0];
  const stuckTranslation: MasterTranslation = {
    masterHash: stuckMaster.master.hash, promptVersion: TRANSLATION_PROMPT_VERSION,
    clauses: { [stuckSummaryId]: { text: gluedSkillClauses[0].target, checks: ['new_skill'] } },
    status: 'pending_review', reviewedBy: SANAD_AUTO_TRANSLATION_REVIEWER, reviewedAtMs: 101,
    createdAtMs: 100, repairAttemptedAtMs: 101,
  };
  const stuckDb = memoryCvDb({ 'sanad_cv_masters/stuck-waw': {
    current: stuckMaster.master, subjectId: 'synthetic-subject', translations: { en: stuckTranslation },
  } });
  const unusedProvider = fakeProvider((req: SanadStructuredRequest<unknown>) => syntheticFidelityVerdicts(req) ?? { clauses: [] });
  const stuckArgs = { convId: 'stuck-waw', lang: 'en' as const };
  const rechecked = await ensureMasterTranslation({ db: stuckDb.db, providers: [unusedProvider], clock: () => 200 }, stuckArgs);
  assert.deepEqual(rechecked, { approved: true, outcome: 'auto_approved_recheck' }, 'storedPendingNewSkillRecheck');
  const unstuckDoc = stuckDb.docs.get('sanad_cv_masters/stuck-waw') as unknown as MasterDoc;
  const unstuck = unstuckDoc.translations!.en!;
  assert.equal(unstuck.status, 'approved');
  assert.equal(unstuck.clauses[stuckSummaryId].text, gluedSkillClauses[0].target);
  assert.deepEqual(unstuck.clauses[stuckSummaryId].checks, []);
  assert(unstuck.clauses[stuckSummaryId].fidelity);
  assert.equal(unstuck.reviewedBy, SANAD_AUTO_TRANSLATION_REVIEWER);
  assert.equal(unstuck.reviewedAtMs, 200);
  assert.deepEqual(translationRepairAttempts(unstuck), [{ atMs: 101, provider: null }], 'legacy attempt history survives a successful recheck');
  assert.equal(approvedMasterTranslations(unstuckDoc, 'en')[stuckSummaryId].text, gluedSkillClauses[0].target);
  assert.deepEqual(await ensureMasterTranslation({ db: stuckDb.db, providers: [unusedProvider] }, stuckArgs),
    { approved: true, outcome: 'existing_approved' }, 'approved recheck is idempotent');
  assert.equal(unusedProvider.calls.length, 1, 'stored pending recheck performs one semantic review without translation or repair');
  console.log('✓ storedPendingNewSkillRecheck: stale new_skill auto-approved despite a spent repair, one semantic review');
  console.log(`✓ translation: ${bad.length} planted failures, 0 misses; ${clean.length} clean translations; reviews, edits, stale hashes and cache`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
