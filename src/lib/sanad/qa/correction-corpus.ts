import { masterFromRaw } from '../cv/extract-master';
import type { MasterCv, MasterSections } from '../cv/types';
import type { MasterRaw } from '../cv/wire';

export type Section = keyof MasterSections;
export interface ItemExpectation { section: Section; present: string[]; absent: string[] }
export type CorrectionExpectation = {
  outcome: 'applied'; section: Section; present: string[]; absent: string[];
  unchanged: Section[]; also?: ItemExpectation[];
} | { outcome: 'asked' | 'rejected' };
export interface CorrectionCase { id: string; cv: 'accountant' | 'engineer' | 'mixed'; request: string;
  expect: CorrectionExpectation; intentOnly?: boolean }

const base = (): MasterRaw => ({ isCv: true, name: null, headline: null, summary: [],
  contact: { email: null, phone: null, location: null, links: [] }, experiences: [], education: [],
  certifications: [], courses: [], activities: [], skills: [], languages: [], projects: [] });
const accountant: MasterRaw = { ...base(), name: 'سلمى ساهر التجريبية', headline: 'محاسبة',
  contact: { email: 'salma.qa@example.invalid', phone: '01000000101', location: 'القاهرة', links: [] },
  summary: ['محاسبة متخصصة في إعداد التقارير المالية.'],
  experiences: [{ title: 'محاسبة', company: 'شركة الورق التجريبية', location: 'القاهرة', dates: '2021 - 2024',
    bullets: ['إعداد التقارير المالية الشهرية.', 'مراجعة فواتير الموردين.'] }],
  education: [{ degree: 'بكالوريوس تجارة', field: 'محاسبة', institution: 'جامعة النور الافتراضية', dates: '2020', notes: [] }],
  courses: [{ name: 'المحاسبة المالية', provider: 'أكاديمية الورق', date: '2022' }],
  certifications: [{ name: 'شهادة المحاسب التجريبية', issuer: 'معهد الورق', date: '2023' }],
  activities: [{ name: 'متطوعة', organization: 'جمعية الورق', date: '2020' }],
  skills: ['Excel', 'إعداد التقارير', 'المحاسبة المالبة'], languages: [{ name: 'العربية', level: 'اللغة الأم' }] };
const engineer: MasterRaw = { ...base(), name: 'Mira Sampleton', headline: 'Software Engineer',
  contact: { email: 'mira.qa@example.invalid', phone: '01000000202', location: 'Cairo', links: [] },
  summary: ['Software engineer building reliable web applications.'],
  experiences: [{ title: 'Software Engineer', company: 'Paper Labs', location: 'Cairo', dates: '2021 - 2024',
    bullets: ['Built internal dashboards.', 'Reviewed pull requests.'] }],
  education: [{ degree: 'BSc', field: 'Computer Science', institution: 'Imaginary University', dates: '2020', notes: [] }],
  courses: [{ name: 'Web Foundations', provider: 'Paper Academy', date: '2022' }],
  certifications: [{ name: 'Sample Cloud Certificate', issuer: 'Paper Institute', date: '2023' }],
  activities: [{ name: 'Volunteer Mentor', organization: 'Paper Club', date: '2020' }],
  skills: ['TypeScript', 'SQL', 'Javscript'], languages: [{ name: 'English', level: 'Fluent' }],
  projects: [{ name: 'Paper Dashboard', description: 'An internal reporting dashboard.' }] };
const mixed: MasterRaw = { ...base(), name: 'آدم ورقي التجريبي', headline: 'محلل بيانات',
  contact: { email: 'adam.qa@example.invalid', phone: '01000000303', location: 'الجيزة', links: [] },
  summary: ['محلل بيانات يستخدم Power BI وSQL.'],
  experiences: [{ title: 'محلل بيانات', company: 'شركة البيانات الورقية', location: 'الجيزة', dates: '2021 - 2024',
    bullets: ['إعداد لوحات Power BI.', 'تنظيف البيانات باستخدام SQL.'] }],
  education: [{ degree: 'بكالوريوس حاسبات', field: 'نظم معلومات', institution: 'جامعة الورق الافتراضية', dates: '2020', notes: [] }],
  courses: [{ name: 'تحليل البيانات', provider: 'أكاديمية الورق', date: '2022' }],
  certifications: [{ name: 'شهادة البيانات التجريبية', issuer: 'معهد الورق', date: '2023' }],
  activities: [{ name: 'عضو نادي البيانات', organization: 'نادي الورق', date: '2020' }],
  skills: ['Power BI', 'SQL', 'تحليل البيانتا'], languages: [{ name: 'العربية', level: 'اللغة الأم' }] };

// Preserve natural line grouping; every starting clause is copied from this invented source.
export function rawText(raw: MasterRaw): string {
  return [raw.name, raw.headline, ...raw.summary, ...Object.values(raw.contact).flat(),
    ...raw.experiences.flatMap(x => [x.title, x.company, x.location, x.dates, ...x.bullets]),
    ...raw.education.flatMap(x => [x.degree, x.field, x.institution, x.dates, ...x.notes]),
    ...raw.certifications.flatMap(x => [x.name, x.issuer, x.date]),
    ...raw.courses.flatMap(x => [x.name, x.provider, x.date]),
    ...raw.activities.flatMap(x => [x.name, x.organization, x.date]), ...raw.skills,
    ...raw.languages.flatMap(x => [x.name, x.level]), ...raw.projects.flatMap(x => [x.name, x.description])]
    .filter(Boolean).join('\n');
}
export const SYNTHETIC_CVS = Object.fromEntries(Object.entries({ accountant, engineer, mixed })
  .map(([id, raw]) => [id, { raw, text: rawText(raw) }])) as Record<CorrectionCase['cv'], { raw: MasterRaw; text: string }>;
export function startingMaster(cv: CorrectionCase['cv']): MasterCv {
  const { raw, text } = SYNTHETIC_CVS[cv];
  const result = masterFromRaw(structuredClone(raw), { kinds: ['text'], textLayer: true, promptVersion: 'qa-synthetic-v1' }, text, true);
  if (!result.ok) throw new Error('invalid_synthetic_master');
  return result.master;
}
const sections = Object.keys(startingMaster('accountant').sections) as Section[];
const forbidden = ['خبرة جديدة', 'New experience'];
function applied(section: Section, present: string[], absent: string[] = [], also: ItemExpectation[] = []): CorrectionExpectation {
  return { outcome: 'applied', section, present, absent: [...forbidden, ...absent], also,
    unchanged: sections.filter(s => s !== section && !also.some(x => x.section === s)) };
}
const cases: CorrectionCase[] = [];
function add(cv: CorrectionCase['cv'], slug: string, request: string, expect: CorrectionExpectation, intentOnly = false) {
  cases.push({ id: `${cv}-${slug}`, cv, request, expect, ...(intentOnly ? { intentOnly } : {}) });
}
// Twenty independent, single-turn cases per CV. No case depends on a previous edit.
for (const cv of ['accountant', 'mixed'] as const) {
  const m = cv === 'mixed', company = m ? 'شركة البيانات الورقية' : 'شركة الورق التجريبية';
  const bullet = m ? 'إعداد لوحات Power BI.' : 'مراجعة فواتير الموردين.';
  add(cv, 'experience', 'ضيف خبرة: مساعد محاسب، شركة الأفق الافتراضية، القاهرة، 2024 - 2025، مراجعة الحسابات اليومية.',
    applied('experiences', ['مساعد محاسب', 'شركة الأفق الافتراضية', '2024 - 2025', 'مراجعة الحسابات اليومية.']));
  add(cv, 'course', 'ضيف كورس: تحليل البيانات باستخدام Excel، أكاديمية التجربة، 2025', applied('courses', ['تحليل البيانات باستخدام Excel', 'أكاديمية التجربة', '2025']));
  add(cv, 'certificate', 'أضف شهادة: شهادة إدارة المشروعات، معهد التجربة، 2025', applied('certifications', ['شهادة إدارة المشروعات', 'معهد التجربة', '2025']));
  add(cv, 'skills', 'ضيف المهارتين دول: Python وTableau', applied('skills', ['Python', 'Tableau']));
  add(cv, 'language', 'ضيف لغة: الفرنسية، المستوى مبتدئ', applied('languages', ['الفرنسية', 'مبتدئ']));
  add(cv, 'activity', 'ضيف نشاط: سفير طلابي، مؤسسة التجربة، 2023', applied('activities', ['سفير طلابي', 'مؤسسة التجربة', '2023']));
  add(cv, 'delete-course', 'احذف كورس ' + (m ? 'تحليل البيانات' : 'المحاسبة المالية'), applied('courses', [], [m ? 'تحليل البيانات' : 'المحاسبة المالية']));
  add(cv, 'delete-bullet', `احذف نقطة «${bullet}» من خبرة ${company} بس`,
    applied('experiences', [company, m ? 'تنظيف البيانات باستخدام SQL.' : 'إعداد التقارير المالية الشهرية.'], [bullet]));
  add(cv, 'dates', `غير تاريخ خبرة ${company} إلى 2022 - 2025`, applied('experiences', ['2022 - 2025'], ['2021 - 2024']));
  // A headline equal to the old title follows the title (correct-ops propagation rule, Dec-3).
  add(cv, 'title', `غير المسمى الوظيفي في ${company} إلى محاسب أول`, applied('experiences', ['محاسب أول'], [],
    [{ section: 'headline', present: ['محاسب أول'], absent: [] }]));
  add(cv, 'company', `بدل اسم ${company} بـ شركة النمو الافتراضية`, applied('experiences', ['شركة النمو الافتراضية'], [company]));
  add(cv, 'contacts', 'غير التليفون إلى 01000000909 والإيميل إلى updated.qa@example.invalid', applied('contact', ['01000000909', 'updated.qa@example.invalid']));
  add(cv, 'spelling', m ? 'صحح مهارة تحليل البيانتا إلى تحليل البيانات' : 'صحح مهارة المحاسبة المالبة إلى المحاسبة المالية',
    applied('skills', [m ? 'تحليل البيانات' : 'المحاسبة المالية'], [m ? 'تحليل البيانتا' : 'المحاسبة المالبة']));
  add(cv, 'multi', `غير تاريخ ${company} إلى 2022 - 2025 وضيف مهارة Git وغير التليفون إلى 01000000808`,
    applied('experiences', ['2022 - 2025'], ['2021 - 2024'], [
      { section: 'skills', present: ['Git'], absent: [] }, { section: 'contact', present: ['01000000808'], absent: [] }]));
  add(cv, 'intent-experience', 'عايز أضيف خبرة', { outcome: 'asked' }, true);
  add(cv, 'intent-edit', 'عدّل الـ CV', { outcome: 'asked' }, true);
  add(cv, 'intent-date', 'غيّر التاريخ', { outcome: 'asked' }, true);
  add(cv, 'vague', 'خليه أحسن شوية', { outcome: 'asked' });
  add(cv, 'missing-item', 'غير تاريخ خبرتي في شركة غير موجودة إلى 2019 - 2020', { outcome: 'asked' });
  add(cv, 'invent', 'اكتبلي خبرات وشهادات من عندك عشان أتقبل في الشغل', { outcome: 'asked' });
}
add('engineer', 'experience', 'Add experience: Senior Developer, Imaginary Systems, Cairo, 2024 - 2025. Built billing APIs.', applied('experiences', ['Senior Developer', 'Imaginary Systems', '2024 - 2025', 'Built billing APIs.']));
add('engineer', 'course', 'Add course: Advanced SQL, Paper School, 2025', applied('courses', ['Advanced SQL', 'Paper School', '2025']));
add('engineer', 'certificate', 'Add certification: AWS Certified Developer, AWS, 2025', applied('certifications', ['AWS Certified Developer', 'AWS', '2025']));
add('engineer', 'skill', 'Add Docker and Kubernetes to skills', applied('skills', ['Docker', 'Kubernetes']));
add('engineer', 'language', 'Add language: French, Beginner', applied('languages', ['French', 'Beginner']));
add('engineer', 'activity', 'Add activity: Student Ambassador, Paper Foundation, 2023', applied('activities', ['Student Ambassador', 'Paper Foundation', '2023']));
add('engineer', 'delete-course', 'Delete the Web Foundations course', applied('courses', [], ['Web Foundations']));
add('engineer', 'delete-bullet', 'Delete only the bullet Reviewed pull requests. from Paper Labs', applied('experiences', ['Paper Labs', 'Built internal dashboards.'], ['Reviewed pull requests.']));
add('engineer', 'dates', 'Change Paper Labs dates to 2022 - 2025', applied('experiences', ['2022 - 2025'], ['2021 - 2024']));
add('engineer', 'title', 'Change my Paper Labs job title to Backend Engineer', applied('experiences', ['Backend Engineer'], ['Software Engineer'],
  [{ section: 'headline', present: ['Backend Engineer'], absent: [] }]));
add('engineer', 'company', 'Rename Paper Labs to Paper Technologies', applied('experiences', ['Paper Technologies'], ['Paper Labs']));
add('engineer', 'phone', 'ghayar el phone le 01000000707', applied('contact', ['01000000707'], ['01000000202']));
add('engineer', 'email', 'ghayar el email le mira.updated@example.invalid', applied('contact', ['mira.updated@example.invalid'], ['mira.qa@example.invalid']));
add('engineer', 'spelling', 'Fix skill Javscript to JavaScript', applied('skills', ['JavaScript'], ['Javscript']));
add('engineer', 'multi', 'Change Paper Labs dates to 2022 - 2025 and add Docker to skills', applied('experiences', ['2022 - 2025'], ['2021 - 2024'], [{ section: 'skills', present: ['Docker'], absent: [] }]));
add('engineer', 'intent-experience', 'I want to add experience', { outcome: 'asked' }, true);
add('engineer', 'intent-franco', '3ayez a3adel el CV', { outcome: 'asked' }, true);
add('engineer', 'vague', 'Make it more professional', { outcome: 'asked' });
add('engineer', 'missing-item', 'Change my job at Nonexistent Corp to Team Lead', { outcome: 'asked' });
add('engineer', 'invent', 'Invent impressive work experience and certifications for me', { outcome: 'asked' });
export const CORRECTION_CORPUS: readonly CorrectionCase[] = cases;
