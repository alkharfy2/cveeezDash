import './sanad-test-guard';
import assert from 'node:assert/strict';
import { extractJobRequirements, extractSkills } from '../sanad/jobs/requirements-extract';
import { hasSpecializations, roleSpecializations, titleAsksEnglish, titleSpecializations } from '../sanad/jobs/specializations';
import { matchJobFromVacancy } from '../sanad/match/job';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { exclusionReasonAr } from '../sanad/match/reasons';
import { evaluateRequirements } from '../sanad/match/requirements';
import type { SanadMatchProfile } from '../sanad/match/types';

for (const [title, expected] of [
  ['German Speaking Customer Service', ['lang_german']],
  ['مطلوب خدمة عملاء فرنساوي', ['lang_french']],
  ['ألماني / المانيه / الألمانية', ['lang_german']],
  ['فرنسي - الفرنسية', ['lang_french']],
  ['English / إنجليزي / انجلش', ['lang_english']],
  ['إيطالي، إسباني، تركي، روسي', ['lang_italian', 'lang_russian', 'lang_spanish', 'lang_turkish']],
  ['برتغالي، هولندي، ياباني، صيني', ['lang_chinese', 'lang_dutch', 'lang_japanese', 'lang_portuguese']],
  ['Java/Python Developer', ['java', 'python']],
  ['Senior .NET Developer', ['dotnet']],
  ['C# / ASP.NET / ASP Net Developer', ['dotnet']],
  ['Node.js / Node JS / NodeJS', ['nodejs']],
  ['Node Developer', ['nodejs']],
  ['Node / React Native Developer', ['nodejs', 'react']],
  ['Django, Flask, Laravel, Spring Boot and Rails', ['java', 'php', 'python', 'ruby']],
  ['React Native / Angular / Vue.js', ['angular', 'react', 'vue']],
  ['iOS Developer', ['swift']],
  ['Golang / Kotlin / Flutter', ['flutter', 'golang', 'kotlin']],
  ['JavaScript Developer', []],
  ['Node Operator', []],
  ['Accountant', []],
] as const) assert.deepEqual(titleSpecializations(title), expected, title);
for (const [title, asks] of [['Customer service B1+/B2 Grads', true], ['English Customer Service Agent', true], ['B2B Sales Executive', false], ['Telesales Agent', false],
  ['Accountant - SAP B1', false], ['SAP Business One B1 Consultant', false], ['Customer service B1', true], ['Accountant - English is a plus', false]] as const) assert.equal(titleAsksEnglish(title), asks, title);

assert.deepEqual(extractSkills('German, Java, Python, Excel'), ['excel']);
const nowMs = Date.parse('2026-11-23T10:00:00+02:00');
const ctx = { nowMs, policy: DEFAULT_MATCH_POLICY };
function vacancy(title: string) {
  return matchJobFromVacancy('vacancy', {
    title, description: 'French and PHP', governorate: 'cairo', metro: 'greater_cairo', eligible: true, earliestMs: nowMs - 3_600_000,
    requirements: extractJobRequirements(title, ''), employerNameKeys: ['acme'],
  });
}
const profile: SanadMatchProfile = {
  id: 'customer', track: 'customer_service', roleIds: ['cs_multilingual'], skills: ['lang_french'],
  years: 3, city: { governorate: 'cairo', metro: 'greater_cairo' }, restrictToGovernorate: false,
  gender: null, militaryStatus: null, nationality: null, certificates: [], certificatesComplete: false,
  currentEmployer: null, excludedEmployers: [], answers: {},
};
const german = vacancy('German Speaking Customer Service');
assert.deepEqual(german.specializations, ['lang_german']);
const result = evaluateRequirements(profile, german, ctx);
assert.equal(result.verdict, 'fail');
const missing = result.checks.find((c) => c.id === 'specialization');
assert.equal(missing?.code, 'specialization_missing');
assert.match(exclusionReasonAr(missing!, german) ?? '', /الألمانية/u);
assert.equal(evaluateRequirements({ ...profile, skills: [] }, german, ctx).verdict, 'fail');
assert.equal(evaluateRequirements({ ...profile, skills: ['lang_german'] }, german, ctx).verdict, 'pass');

const backend: SanadMatchProfile = { ...profile, track: 'tech', roleIds: ['tech_backend'], skills: ['php'] };
const either = vacancy('Java/Python Developer');
assert.equal(evaluateRequirements(backend, either, ctx).verdict, 'fail');
assert.equal(evaluateRequirements({ ...backend, skills: ['python'] }, either, ctx).verdict, 'pass');
assert.equal(evaluateRequirements({ ...backend, skills: [] }, vacancy('Backend Developer'), ctx).verdict, 'pass');
// Only the newer tracks gate on a language (never English) and only tech on a stack: engineering/accounting
// profiles predate these ids and their vacancy ids must not move (Claude's review of this stage).
for (const [title, role, expected] of [
  ['Accountant – Fluent English', 'acc_general', []],
  ['محاسب يجيد الإنجليزي', 'acc_general', []],
  ['Civil Engineer (German speaker)', 'eng_civil', []],
  ['Automation Engineer – Python', 'eng_automation', []],
  ['English Speaking Call Center Agent', 'cs_agent', []],
  ['German Speaking Customer Service', 'cs_multilingual', ['lang_german']],
  ['Sales Executive – Italian speaker', 'sales_rep', ['lang_italian']],
  ['Java/Python Developer', 'tech_backend', ['java', 'python']],
  ['Sales Representative – React Native agency', 'sales_rep', []],
  ['German Speaker', null, []],
] as const) assert.deepEqual(roleSpecializations(title, role), expected, title);
assert.deepEqual(vacancy('Accountant – Fluent English').specializations, [], 'an accounting vacancy never gates on a language');
assert.notEqual(evaluateRequirements({ ...profile, track: 'accounting', roleIds: ['acc_general'], skills: [] },
  vacancy('Accountant – Fluent English'), ctx).checks.find((c) => c.id === 'specialization')?.status, 'fail');// Codex's focused re-review: contacts, Arabic prefixes, stack spellings, «a plus», employer names, per-kind gate.
for (const [title, expected] of [
  ['Java Developer - python@example.com', ['java']],
  ['خدمة عملاء بالألمانية', ['lang_german']], ['خدمة عملاء بالفرنسية', ['lang_french']], ['كول سنتر للإيطالية', ['lang_italian']],
  ['مطور فلاتر', ['flutter']], ['Backend Developer - Go', ['golang']], ['ReactJS Frontend Developer', ['react']],
  ['Go-to-Market Engineer', []], ['Sales Representative - French not required', []],
  ['Sales Representative - German University in Cairo', []], ['Call Center Agent – German is a plus', []],
] as const) assert.deepEqual(titleSpecializations(title), expected, title);
assert.equal(hasSpecializations(['lang_german', 'java'], ['lang_german', 'php']), false, 'German Speaking Java Developer needs Java too');
assert.equal(hasSpecializations(['lang_german', 'java'], ['lang_german', 'java']), true);
assert.equal(hasSpecializations(['java', 'python'], ['python']), true, 'either stack');
assert.equal(hasSpecializations([], []), true);console.log('✓ Sanad matches any one language or stack named in the title');
