import './sanad-test-guard';
import assert from 'node:assert/strict';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { selectionToCvV2 } from '../sanad/cv/selection-to-cv';
import { validateTailoredCv, validateMappedCv, expectedPrintedStrings, expectedPrintedIdentifiers, presetLabels } from '../sanad/cv/validate-cv';

let pairs = 0;
for (let i = 0; i < MASTER_CV_FIXTURES.length; i++) for (let j = 0; j < JOB_POST_FIXTURES.length; j++) {
  const master = validationMaster(i), selection = tailorFromMaster(master, validationBrief(j), { years: MASTER_CV_FIXTURES[i].years });
  const input = { master, selection, lang: selection.lang };
  const result = validateTailoredCv(input); pairs++;
  assert(result.ok, `fixture pair ${i}/${j}: ${result.violations.map(v => `${v.code}:${v.path}`).join(',')}`);
  assert(expectedPrintedStrings(master, selection, selection.lang).length > 0);
}
const master = validationMaster(), selection = tailorFromMaster(master, validationBrief(), { years: 6 });
const input = { master, selection, lang: selection.lang };
const has = (code: string, r: ReturnType<typeof validateTailoredCv>) => assert(!r.ok && r.violations.some(v => v.code === code), `expected ${code}`);
// B1: an existing id cannot reclassify a course as a certification.
const courseAsCert = structuredClone(selection), course = master.sections.courses[0];
courseAsCert.sections.certifications = [{ id: 't99', name: course.name, issuer: null, date: null }];
const wrongSlot = validateTailoredCv({ ...input, selection: courseAsCert });
assert(wrongSlot.violations.some(v => v.code === 'clause_wrong_slot' && v.token === course.name && v.path === 'certifications.t99.name'), 'B1-course-reclassification');
assert(validateTailoredCv(input).ok, 'B1-original-slots-control');
assert.deepEqual(new Set(expectedPrintedIdentifiers(master, selection, selection.lang)), new Set(master.clauses.filter(c => ['email', 'phone', 'link'].includes(c.kind)).map(c => c.text)), 'B2-contact-expectations');
for (const control of ['\u00ad', '\u061c']) {
  const m = selectionToCvV2(master, selection.sections, selection.lang);
  m.profile.summary[selection.lang] += control;
  has('invisible_chars', validateMappedCv(input, m));
}
const foreign = structuredClone(selection); foreign.sections.skills.push('c9999');
has('unknown_clause', validateTailoredCv({ ...input, selection: foreign }));
has('stale_master', validateTailoredCv({ ...input, selection: { ...selection, masterHash: 'stale' } }));
has('stale_master', validateTailoredCv({ ...input, selection: { ...selection, masterVersion: 999 } }));
const original = selectionToCvV2(master, selection.sections, selection.lang);
const mutate = (fn: (m: typeof original) => void) => { const m = structuredClone(original); fn(m); return validateMappedCv(input, m); };
has('unexpected_field', mutate(m => { m.profile.contact.website = 'https://invented.example.org'; }));
has('unexpected_field', mutate(m => { m.profile.education[0].gpa = '4.0'; }));
has('unexpected_field', mutate(m => { m.profile.experiences[0].isCurrent = true; }));
has('unexpected_field', mutate(m => { m.profile.experiences[0].location = { ar: '', en: 'Invented location' }; }));
has('unexpected_field', mutate(m => { m.document.profile!.contact.website = 'https://invented.example.org'; }));
has('clause_altered', mutate(m => { m.profile.summary[selection.lang] += ' invented'; }));
has('clause_altered', mutate(m => { m.document.profile!.summary[selection.lang] += ' invented'; }));
has('unexpected_field', mutate(m => { m.document.blocks.push({ id: 'unexpected', type: 'custom-text', order: 999, column: 'main',
  visible: true, style: {}, customContent: { ar: '', en: 'Invented content' } }); }));
has('unexpected_field', mutate(m => { m.document.blocks[0].style.customTitle = { ar: '', en: 'Invented title' }; }));
has('unexpected_field', mutate(m => { m.document.blocks[0].style.customTitle = { ar: 'عنوان مخترع', en: '' }; }));
has('unexpected_field', mutate(m => { m.profile.contact.website = 'Education'; }));
has('validator_error', validateTailoredCv({ ...input, master: null as unknown as typeof master }));
const id = master.sections.summary[0], translation = { t1: { sourceClauseId: id, text: 'ملخص مترجم معتمد' } };
assert(validateTailoredCv({ ...input, approvedTranslations: translation }).ok, 'approved translation maps and validates');
assert(presetLabels('en').includes('Work Experience')); assert(presetLabels('ar').includes('الخبرة العملية'));
console.log(`CV validator: ${pairs} fixture/post pairs passed; tampered content, fallback, snapshot, selections and titles refused`);
