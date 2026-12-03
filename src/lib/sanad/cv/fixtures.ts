/** Entirely fictional, synthetic public test data. Never represents a customer; public data class allowed. */
import type { MasterRaw } from './wire';

interface Fixture { id: string; years: number; text: string; golden: MasterRaw }
const contact = (id: string, location = 'Cairo, Egypt'): MasterRaw['contact'] => ({
  email: `${id}@example.com`, phone: '+20 100 000 0000', location, links: [`https://example.com/${id}`],
});
const civil: MasterRaw = {
  isCv: true, activities: [], name: 'Avery Synthetic Civil', headline: 'Civil Engineer',
  summary: ['Civil engineer with six years of experience in fictional residential construction.'], contact: contact('synthetic-civil'),
  experiences: [
    { title: 'Senior Site Engineer', company: 'Imaginary Concrete Works', location: 'Giza, Egypt', dates: 'Jan 2022 - Jan 2024',
      bullets: ['Supervised concrete pours for two residential blocks.', 'Reviewed reinforcement drawings before site inspections.',
        'Prepared weekly progress reports for the project manager.', 'Coordinated survey levels with the site team.'] },
    { title: 'Site Engineer', company: 'Example Structures Studio', location: 'Cairo, Egypt', dates: 'Jan 2020 - Jan 2022',
      bullets: ['Checked formwork dimensions against approved drawings.', 'Recorded daily quantities in the site register.', 'Followed up material deliveries with procurement.'] },
    { title: 'Junior Civil Engineer', company: 'Fictional Building Lab', location: 'Giza, Egypt', dates: 'Jan 2018 - Jan 2020',
      bullets: ['Assisted with quantity takeoffs for tender packages.', 'Updated AutoCAD drawings after design reviews.', 'Logged inspection requests and consultant comments.'] },
  ],
  education: [{ degree: 'Bachelor of Engineering', field: 'Civil Engineering', institution: 'Synthetic Engineering University', dates: '2017', notes: ['Graduation project: reinforced concrete frame design.'] }],
  certifications: [{ name: 'Construction Safety Certificate', issuer: 'Fictional Safety Institute', date: '2021' }],
  courses: [{ name: 'Quantity Surveying Fundamentals', provider: 'Example Training Centre', date: '2019' }],
  skills: ['AutoCAD', 'Quantity surveying', 'Concrete inspection', 'Microsoft Excel'],
  languages: [{ name: 'Arabic', level: 'Native' }, { name: 'English', level: 'Professional working proficiency' }],
  projects: [{ name: 'Synthetic Housing Block', description: 'Prepared structural quantity schedules for a fictional housing block.' }],
};
const mechanical: MasterRaw = {
  isCv: true, activities: [], name: 'Rowan Synthetic Mechanical', headline: 'Mechanical Engineer', summary: ['Mechanical engineer with three years in fictional manufacturing maintenance.'],
  contact: contact('synthetic-mechanical'),
  experiences: [{ title: 'Maintenance Engineer', company: 'Imaginary Motion Factory', location: 'Cairo, Egypt', dates: 'March 2021 to March 2024',
    bullets: ['Scheduled preventive maintenance for production pumps.', 'Recorded equipment downtime in the maintenance log.',
      'Inspected bearings and couplings during planned shutdowns.', 'Prepared spare parts requests for the maintenance supervisor.'] }],
  education: [{ degree: 'Bachelor of Engineering', field: 'Mechanical Engineering', institution: 'Example Technical University', dates: '2020', notes: [] }],
  certifications: [], courses: [{ name: 'Hydraulic Systems Basics', provider: 'Synthetic Technical Academy', date: '2022' }],
  skills: ['SolidWorks', 'Preventive maintenance', 'Hydraulics'], languages: [{ name: 'English', level: 'Fluent' }],
  projects: [{ name: 'Fictional Pump Test Rig', description: 'Documented pump operating readings during a training project.' }],
};
const accountant: MasterRaw = {
  isCv: true, activities: [], name: 'Morgan Synthetic Ledger', headline: 'Accountant', summary: ['Accountant with four years in fictional trading companies.'], contact: contact('synthetic-ledger'),
  experiences: [{ title: 'General Accountant', company: 'Example Trading House', location: 'Cairo, Egypt', dates: '01/2020 - 01/2024',
    bullets: ['Reconciled bank accounts at month end.', 'Prepared supplier payment schedules for review.', 'Recorded sales invoices and credit notes.', 'Maintained fixed asset depreciation schedules.'] }],
  education: [{ degree: 'Bachelor of Commerce', field: 'Accounting', institution: 'Fictional Commerce University', dates: '2019', notes: [] }],
  certifications: [{ name: 'CMA in progress', issuer: null, date: null }], courses: [{ name: 'Financial Reporting Workshop', provider: 'Example Finance Academy', date: '2022' }],
  skills: ['Microsoft Excel', 'Bank reconciliation', 'Accounts payable'], languages: [{ name: 'Arabic', level: 'Native' }, { name: 'English', level: 'Good' }], projects: [],
};
const cost: MasterRaw = {
  isCv: true, activities: [], name: 'شخصية تكاليف افتراضية', headline: 'محاسب تكاليف', summary: ['محاسب تكاليف بخبرة ثماني سنوات في مصانع وهمية للاختبار.'], contact: contact('synthetic-cost', 'القاهرة، مصر'),
  experiences: [
    { title: 'محاسب تكاليف أول', company: 'مصنع الإنتاج الافتراضي', location: 'القاهرة', dates: 'يناير 2020 - يناير 2024',
      bullets: ['أعددت تقارير تكلفة الإنتاج الشهرية.', 'راجعت استهلاك المواد الخام مع إدارة المخازن.', 'حللت انحرافات التكلفة الفعلية عن الموازنة.', 'تابعت تكلفة أوامر التشغيل حتى الإغلاق.'] },
    { title: 'محاسب تكاليف', company: 'شركة الصناعة الخيالية', location: 'الجيزة', dates: 'يناير 2016 - يناير 2020',
      bullets: ['سجلت حركات المخزون في دفاتر التكاليف.', 'راجعت تسويات الجرد مع فريق الحسابات.', 'أعددت كشوف توزيع المصروفات الصناعية.'] },
  ],
  education: [{ degree: 'بكالوريوس تجارة', field: 'محاسبة', institution: 'جامعة التجارة الافتراضية', dates: '٢٠١٥', notes: ['مشروع التخرج عن محاسبة التكاليف الصناعية.'] }],
  certifications: [{ name: 'شهادة محاسبة تكاليف تجريبية', issuer: 'المعهد المالي الافتراضي', date: '٢٠١٩' }],
  courses: [{ name: 'تحليل انحرافات التكاليف', provider: 'مركز التدريب الخيالي', date: '٢٠٢١' }],
  skills: ['تحليل التكاليف', 'إعداد الموازنات', 'متابعة المخزون', 'التسويات الشهرية'], languages: [{ name: 'العربية', level: 'اللغة الأم' }, { name: 'الإنجليزية', level: 'جيد' }],
  projects: [{ name: 'نموذج تكلفة افتراضي', description: 'أعددت نموذج تكلفة لمنتج صناعي خيالي لأغراض التدريب.' }],
};
const electrical: MasterRaw = {
  isCv: true, activities: [], name: 'شخصية كهرباء افتراضية', headline: 'Electrical Engineer', summary: ['مهندس كهرباء يعمل في مشروعات مبان افتراضية.', 'Electrical design and site coordination for synthetic projects.'],
  contact: contact('synthetic-electrical', 'القاهرة، مصر'),
  experiences: [{ title: 'مهندس كهرباء', company: 'Imaginary Power Studio', location: 'القاهرة', dates: 'Jan 2020 - Jan 2024',
    bullets: ['راجعت لوحات توزيع الأحمال الكهربائية.', 'Prepared cable schedules for fictional office floors.', 'نسقت مسارات الكابلات مع فريق الموقع.', 'Checked lighting layouts against approved drawings.'] }],
  education: [{ degree: 'بكالوريوس هندسة', field: 'Electrical Power', institution: 'جامعة الهندسة الافتراضية', dates: '٢٠١٩', notes: ['مشروع التخرج عن حماية المحولات.', 'Graduation grade: Very Good.'] }],
  certifications: [{ name: 'شهادة سلامة افتراضية', issuer: 'Example Safety Academy', date: '2021' }],
  courses: [{ name: 'تصميم شبكات الجهد المنخفض', provider: 'Synthetic Power Academy', date: '2022' }],
  skills: ['AutoCAD', 'حساب الأحمال', 'ETAP', 'تصميم الإضاءة', 'Cable sizing', 'تنسيق الموقع'],
  languages: [{ name: 'العربية', level: 'اللغة الأم' }, { name: 'English', level: 'Professional working proficiency' }],
  projects: [{ name: 'مشروع مكتب افتراضي', description: 'Prepared electrical load schedules for a fictional office.' }],
};
/** Plain text fixture layout; all field values appear on their own lines, without generated CV prose. */
function plain(raw: MasterRaw): string {
  const lines = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value)
    ? value.flatMap(lines) : value && typeof value === 'object' ? Object.values(value).flatMap(lines) : [];
  return ['SYNTHETIC CV — entirely fictional test data; all people and organisations are invented.',
    'سيرة وهمية بالكامل للاختبار فقط.', ...Object.entries(raw).flatMap(([key, value]) => [key.toUpperCase(), ...lines(value)])].join('\n');
}
export const MASTER_CV_FIXTURES: readonly Fixture[] = [
  { id: 'civil', years: 6, golden: civil, text: plain(civil) },
  { id: 'mechanical', years: 3, golden: mechanical, text: plain(mechanical) },
  { id: 'accountant', years: 4, golden: accountant, text: plain(accountant) },
  { id: 'cost', years: 8, golden: cost, text: plain(cost) },
  { id: 'electrical', years: 4, golden: electrical, text: plain(electrical) },
];

/** Six Arabic-only profiles for I5. Invented people, employers and universities, never customer data. */
export const ARABIC_EVAL_FIXTURES: readonly Fixture[] = [
  ['مدني', 'مهندس مدني', 'راجعت أعمال الخرسانة في مشروع افتراضي.', 'حصر الكميات'],
  ['كهرباء', 'مهندس كهرباء', 'راجعت لوحات توزيع الأحمال في مبنى افتراضي.', 'تصميم الإضاءة'],
  ['ميكانيكا', 'مهندس ميكانيكا', 'تابعت صيانة المضخات في مصنع افتراضي.', 'الصيانة الوقائية'],
  ['حسابات', 'محاسب عام', 'راجعت التسويات البنكية في شركة افتراضية.', 'التسويات البنكية'],
  ['تكاليف', 'محاسب تكاليف', 'أعددت تقارير تكلفة الإنتاج في مصنع افتراضي.', 'تحليل التكاليف'],
  ['مراجعة', 'مراجع داخلي', 'راجعت المستندات المالية في شركة افتراضية.', 'المراجعة الداخلية'],
].map(([name, headline, bullet, skill], index) => {
  const id = `arabic-eval-${index + 1}`;
  const golden: MasterRaw = { isCv: true, activities: [], name: `شخصية ${name} خيالية`, headline,
    summary: [`${headline} يعمل في منشآت خيالية للاختبار فقط.`], contact: contact(id, 'القاهرة، مصر'),
    experiences: [{ title: headline, company: 'الشركة الخيالية للاختبار', location: 'القاهرة',
      dates: 'يناير 2021 - يناير 2024', bullets: [bullet] }],
    education: [{ degree: 'بكالوريوس', field: name, institution: 'الجامعة الخيالية للاختبار', dates: '2020', notes: [] }],
    certifications: [], courses: [], skills: [skill], languages: [{ name: 'العربية', level: 'اللغة الأم' }], projects: [] };
  return { id, years: 3, golden, text: plain(golden) };
});
