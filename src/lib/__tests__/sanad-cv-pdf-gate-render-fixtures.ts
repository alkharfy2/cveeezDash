import { masterFromRaw, MASTER_PROMPT_VERSION } from '../sanad/cv/extract-master';
import type { MasterRaw } from '../sanad/cv/wire';

/** Entirely invented regression CV: no customer text or provider calls. Keep the
 * marked words in the source; the production render shell must strip harakat.
 * Latin skills deliberately repeat inside longer Arabic bullets to exercise
 * phrase allocation, and every long skill must survive wrapping without clips.
 */
const arabicRegressions: MasterRaw = {
  isCv: true, name: 'شخصية اختبار افتراضية', headline: 'محاسب تجريبي',
  summary: ['عملت مؤسسًا في دُكّانة افتراضية وسجلت جنيهًا في دفتر تجريبي.', 'محلل بيانات يستخدم Power BI وSQL.'],
  contact: { email: 'render-regression@example.com', phone: '+20 100 000 0000', location: 'القاهرة، مصر', links: [] },
  experiences: [{ title: 'محاسب اختبارات', company: 'شركة الدفاتر الخيالية', location: 'القاهرة', dates: '2011-2013',
    bullets: [
      'أعددت تقارير تجريبية باستخدام Excel / Google Sheets لمتابعة المصروفات.',
      'راجعت تقارير PromptMaster وسجلت جنيهًا إضافيًا في دُكّانة خيالية.',
      'عملت مؤسسًا لنظام تجريبي يستخدم Excel / Google Sheets لإعداد تقارير الميزانية.',
    ] }],
  education: [{ degree: 'بكالوريوس تجارة', field: 'محاسبة تجريبية', institution: 'جامعة الاختبارات الخيالية',
    dates: '2007-2011', notes: ['أعددت تقارير عن توزيع الميزانية في مشروع خيالي.'] }],
  certifications: [], courses: [
    { name: 'تدريب البيانات الافتراضي', provider: 'مركز الاختبارات', date: 'أغسطس 2016 – فبراير 2017 (75 ساعة تدريبية)' },
    { name: 'تدريب السجلات الخيالي', provider: 'مركز الاختبارات', date: 'يناير ٢٠٢٠ – ديسمبر ٢٠٢٣ (٣ سنوات و١١ شهراً)' },
    { name: 'تدريب التقارير الافتراضي', provider: 'مركز الاختبارات', date: 'يناير ٢٠٢٦ – يوليو ٢٠٢٦ (٦ أشهر)' },
  ], projects: [],
  activities: [{ name: 'Synthetic Student Ambassador', organization: 'Imaginary Technology Club', date: '2023' }],
  languages: [{ name: 'العربية', level: 'اللغة الأم' }],
  skills: [
    'Excel / Google Sheets', 'PromptMaster',
    'إعداد تقارير المحاسبة المالية وتحليل نتائج الأعمال للمشروعات الافتراضية',
    'مراجعة سجلات المصروفات والإيرادات ومطابقة أرصدة الحسابات البنكية الشهرية',
    'تصميم نماذج متابعة المخزون وتوثيق حركة المواد في المستودعات التجريبية',
    'إعداد الموازنات التقديرية ومتابعة الانحرافات وتفسير أسباب تغير التكاليف',
    'تنظيم مستندات المشتريات والمبيعات وتسجيل القيود المحاسبية بصورة دورية',
    'تحليل بيانات الميزانية وإعداد جداول مقارنة الأداء بين الفترات المالية',
    'متابعة مستحقات الموردين والعملاء وتنسيق جداول السداد والتحصيل المنتظمة',
    'إعداد كشوف الأجور ومراجعة الاستقطاعات وتوثيق بيانات العاملين الافتراضيين',
    'تطوير إجراءات الرقابة الداخلية ومراجعة سلامة الدورة المستندية للشركات',
    'تنسيق أعمال الجرد الدوري ومراجعة الفروق وتسجيل التسويات المحاسبية',
    'حساب تكلفة المنتجات وتوزيع المصروفات الصناعية على مراكز التكلفة',
    'إدارة ملفات الأصول الثابتة ومتابعة حساب الإهلاك وتحديث السجلات السنوية',
    'توثيق السياسات المالية وإعداد دليل إجراءات مبسط لفريق العمل التجريبي',
    'إعداد عروض تحليلية لنتائج الأعمال وتوضيح مؤشرات الأداء المالي للإدارة',
  ],
};

/** Invented shapes of two real Arabic masters that failed only on production Chromium (Dec-3 archive QA): a long
 * comma list wrapped over several lines, long bullets with parenthesised Latin (AP)/(AR), duration date lines. */
const longArabicParagraphs: MasterRaw = {
  isCv: true, name: 'شخصية اختبار ثانية', headline: 'مهندس مشروعات تجريبي',
  summary: ['مهندس مدني متخصص في إدارة المشاريع التجريبية، إعداد العطاءات الفنية والمالية، مراجعة العقود الافتراضية، تحليل الأسعار، إعداد مستخلصات المقاولين، والإشراف الميداني على المواقع الخيالية.'],
  contact: { email: 'render-two@example.com', phone: '+20 100 000 0001', location: 'الجيزة', links: [] },
  experiences: [
    { title: 'محاسب عام تجريبي', company: 'شركة التجارة الافتراضية', location: 'الجيزة', dates: 'يناير ٢٠٢٠ – ديسمبر ٢٠٢٣ (٣ سنوات و١١ شهراً)',
      bullets: ['إدارة الدورة المحاسبية الكاملة، بما في ذلك حسابات الموردين (AP)، وحسابات العملاء (AR)، وتسوية الأستاذ العام في شركة تجريبية.',
        'إعداد التقارير المالية الشهرية والسنوية ومتابعة التدفقات النقدية واتخاذ القرارات بناءً على تحليل البيانات المالية الافتراضية.'] },
    { title: 'مساعد محاسب تجريبي', company: 'مؤسسة الحسابات الخيالية', location: 'القاهرة', dates: 'يناير ٢٠٢٦ – يوليو ٢٠٢٦ (٦ أشهر)',
      bullets: ['متابعة القيود اليومية ومطابقة كشوف الحسابات البنكية.'] },
  ],
  education: [{ degree: 'بكالوريوس تجارة', field: 'محاسبة', institution: 'جامعة تجريبية', dates: '2019', notes: [] }],
  certifications: [], courses: [], projects: [], activities: [],
  languages: [{ name: 'العربية', level: 'اللغة الأم' }], skills: ['Excel', 'SAP', 'إعداد الموازنات'],
};

function syntheticMaster(raw: MasterRaw) {
  // Separate source lines preserve the same verbatim/grouping checks as intake.
  const lines = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value)
    ? value.flatMap(lines) : value && typeof value === 'object' ? Object.values(value).flatMap(lines) : [];
  const result = masterFromRaw(raw,
    { kinds: ['text'], textLayer: true, promptVersion: MASTER_PROMPT_VERSION }, lines(raw).join('\n'), true);
  if (!result.ok || result.master.reviewRequired) throw new Error('Invalid synthetic render regression fixture');
  return result.master;
}
export function arabicRenderRegressionMaster() { return syntheticMaster(arabicRegressions); }
export function longArabicParagraphMaster() { return syntheticMaster(longArabicParagraphs); }
