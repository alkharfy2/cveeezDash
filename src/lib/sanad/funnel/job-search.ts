import { normalizeText } from '@/lib/funnel/arabic';
import { judgeFreshness } from '../jobs/dates';
import { placeDistance, placeMatches } from '../jobs/places';
import { classifyRole, displayJobTitle, isJobDigest, isReservedPost, phraseMatcher, RARE_LANGUAGE_RE, SANAD_ROLES, stripContacts, titleIsSentence, titleSeniority, WORKER_TRACKS,
  type SanadRoleId, type SanadTrack } from '../jobs/roles';
import { titleAsksEnglish, titleSpecializations } from '../jobs/specializations';
import type { SanadSkillId } from '../jobs/vocab';
import type { SanadMatchJob } from '../match/types';
import { postGender, uniquePosts, type PostGender } from '../match/post-identity';
import { titleNamesAbroad } from '../match/requirements';
import { customerPlace } from './customer-place';
import type { Avoid, JobSearch } from './types';

type Field = JobSearch['field'];
// People often reply with a field, while the vacancy classifier expects a job title.
const fields: [Field, (text: string) => boolean][] = [
  [{ track: 'customer_service', roleId: null }, phraseMatcher(['الرد على الرسائل', 'ارد على رسايل', 'ارد على مكالمات', 'ارد على مكلمات', 'ارد على التليفونات', 'الرد على المكالمات', 'الرد على التليفونات', 'رد على رسايل', 'رد على الرسائل', 'رد على العملاء', 'رد علي العملاء', 'الرد على العملاء', 'ارد على العملاء', 'خدمة عملاء شات',
    'مدوريتور', 'موديريتور', 'مودريتور', 'مودريتر', 'موديراتور', 'موديرتور'])],
  // Fields named the way a course names them: the classifier below knows their job titles only.
  [{ track: 'tech', roleId: 'tech_data' }, phraseMatcher(['data analysis', 'داتا اناليسيس', 'داتا اناليست', 'تحليل داتا'])],
  [{ track: 'tech', roleId: 'tech_software' }, phraseMatcher(['software engineering', 'software engineer', 'هندسة برمجيات', 'مهندس برمجيات', 'مهندسة برمجيات', 'web development', 'ويب ديفلوبمنت'])],
  [{ track: 'tech', roleId: 'tech_qa' }, phraseMatcher(['software testing', 'testing', 'سوفتوير تيستنج'])],
  [{ track: 'tech', roleId: 'tech_support' }, phraseMatcher(['help desk', 'هيلب ديسك'])],
  [{ track: 'engineering', roleId: 'eng_telecom' }, phraseMatcher(['شبكات', 'مهندس شبكات', 'مهندسة شبكات', 'networking', 'network engineer'])],
  [{ track: 'engineering', roleId: 'eng_interior' }, phraseMatcher(['ديكور', 'مهندس ديكور', 'مهندسة ديكور', 'interior design'])],
  [{ track: 'supply_chain', roleId: 'scm_worker' }, phraseMatcher(['تحميل وتنزيل', 'تحميل بضاعة', 'تنزيل بضاعة', 'شيال', 'شيالين', 'عتال', 'عتالين', 'تباع', 'تباع عربية', 'تباع نقل'])],
  [{ track: 'hr_admin', roleId: 'adm_data_entry' }, phraseMatcher(['داتا انتري', 'داتا انتري اونلاين', 'داتا انترى', 'داتا', 'اكسيل', 'الاكسيل'])],
  [{ track: 'engineering', roleId: 'eng_hse' }, phraseMatcher(['الامن الصناعي', 'امن صناعي', 'سلامة وصحة مهنية', 'السلامة والصحة المهنية', 'سلامه مهنيه', 'اخصائي سلامة', 'hse'])],
  [{ track: 'engineering', roleId: null }, phraseMatcher(['هندسة', 'الهندسة', 'مهندس', 'مهندسة', 'engineering', 'engineer'])],
  [{ track: 'accounting', roleId: null }, phraseMatcher(['المحاسبة', 'محاسبة', 'حسابات', 'الحسابات', 'accounting', 'امين خزينة', 'امين خزنة'])],
  [{ track: 'sales', roleId: null }, phraseMatcher(['المبيعات', 'مبيعات', 'السيلز', 'سيلز', 'البيع', 'بياع', 'بياعة', 'ببيع', 'ابيع', 'بابيع', 'مندوب', 'مندوبة', 'مندوب عام', 'سيلز مان', 'sales'])],
  [{ track: 'sales', roleId: 'sales_retail' }, phraseMatcher(['محلات', 'المحلات', 'محل ملابس', 'محلات ملابس', 'في محل', 'ف محل', 'شغل محل', 'بايع', 'بايعه', 'بائع', 'بائعة'])],
  [{ track: 'customer_service', roleId: null }, phraseMatcher(['خدمه عملاء', 'خدمه العملاء', 'خدمة عمله', 'خدمه عملا', 'كول سنتر', 'الكول سنتر', 'كولسنتر', 'كول سينتر',
    'customer service', 'call center'])],
  [{ track: 'tech', roleId: null }, phraseMatcher(['برمجة', 'البرمجة', 'مبرمج', 'مبرمجة', 'تكنولوجيا المعلومات', 'it', 'اي تي', 'software', 'programming'])],
  [{ track: 'marketing', roleId: 'mkt_design' }, phraseMatcher(['جرافيك', 'الجرافيك', 'تصميم', 'التصميم', 'مصمم', 'مصممة', 'فوتوشوب', 'رسامة', 'رسام'])],
  [{ track: 'marketing', roleId: null }, phraseMatcher(['التسويق', 'تسويق', 'ماركتنج', 'ماركتينج', 'الماركتنج', 'marketing', 'دعاية', 'الدعاية', 'دعايا', 'الدعايا', 'دعاية واعلان',
    'كونتنت', 'كونتينت', 'كونت كريتور', 'كونتت كريتور', 'محتوى', 'سوشيال', 'علاقات عامة', 'العلاقات العامة'])],
  [{ track: 'hr_admin', roleId: 'hr_specialist' }, phraseMatcher(['hr', 'اتش ار', 'الموارد البشرية', 'موارد بشرية'])],
  [{ track: 'hr_admin', roleId: 'adm_office' }, phraseMatcher(['إدارة', 'الإدارة', 'إداري', 'ادارى', 'إدارية', 'اعمال ادارية', 'admin', 'سكرتارية', 'السكرتارية', 'السكرتيره',
    'ادارة اعمال', 'ادارة الاعمال', 'اداره مكتب', 'مدير اداري'])],
  [{ track: 'hr_admin', roleId: 'adm_reception' }, phraseMatcher(['استقبال', 'الاستقبال', 'ريسبشن', 'رسيبشن', 'الريسبشن'])],
  [{ track: 'supply_chain', roleId: null }, phraseMatcher(['سلاسل الإمداد', 'اللوجستيات', 'المشتريات', 'مشتريات', 'مشريات', 'المخازن', 'مخازن', 'مخزن', 'امين مخزن', 'شركات الشحن', 'اوبريشن شحن'])],
];

/** The numbered menu Sanad sends (copy.JOB_FIELDS_MENU keeps the same order). */
const MENU_FIELDS: readonly Field[] = [
  { track: 'accounting', roleId: null }, { track: 'sales', roleId: null }, { track: 'customer_service', roleId: null },
  { track: 'hr_admin', roleId: 'adm_office' }, { track: 'hr_admin', roleId: 'hr_specialist' }, { track: 'marketing', roleId: null },
  { track: 'tech', roleId: null }, { track: 'engineering', roleId: null }, { track: 'supply_chain', roleId: null },
];
/** «أي حاجة»: the fields that take people without a specialty. */
export const ENTRY_TRACKS: readonly SanadTrack[] = ['customer_service', 'sales', 'hr_admin'];
export const ANY_FIELD: Field = { track: 'customer_service', roleId: null };

// Only explicit occupations, after the supported-role lookup. A typo or an unknown
// city is not evidence that Sanad can't serve the customer's field.
const otherOccupations = phraseMatcher([
  'سواقه', 'السواقه', 'بارستا', 'باريستا', 'كهربائي', 'كهربائى', 'كهرباء', 'الكهرباء', 'كهربا', 'فني كهربا', 'فني', 'فنى', 'الفني', 'كهربائي كنترول', 'كهربائي سيارات', 'ميكانيكي',
  'مدير مطعم', 'مطعم', 'مطاعم', 'فني انتاج ادوية', 'سياحة وفنادق', 'سياحة', 'السياحة', 'شركة سياحة', 'فنادق', 'الفنادق', 'فندق', 'مهنة فنادق',
  'هاوس كيبنج', 'هاوس كيبينج', 'هاوس كيك', 'هاوس', 'housekeeping', 'hotel', 'hotels', 'الأغذية والمشروبات', 'اغذية ومشروبات', 'خدمة الغرف', 'خدمة الغرفة',
  'طبيب', 'طبيبة', 'دكتور اسنان', 'صيدلي', 'صيدلانية', 'صيدلة', 'صيدليه', 'الأدوية', 'ادوية', 'تمريض', 'التمريض', 'ممرض', 'ممرضة', 'ممرضه', 'علاج طبيعي', 'تمريض خاص',
  'مدارس', 'المدارس', 'في مدرسة', 'مشرفة مدرسة', 'مدرس', 'مدرسة لغة', 'مدرسة من', 'شغل مدرسة', 'مدرسة ابتدائي', 'معلم', 'معلمة', 'مدرسة رياض', 'رياض اطفال', 'رياض الأطفال', 'تدريس', 'التدريس', 'حضانة', 'حضانه', 'مشرفة باص', 'مشرف باص', 'باص مدرسة',
  'محامي', 'محامية', 'محاماة', 'محاماه', 'مستشار قانوني',
  'شغل بالسيارة', 'شغل بسيارتي', 'بعربيتي', 'بسيارتي', 'شغل بعربية', 'سائق', 'السائق', 'سواق', 'سائقين', 'سواقين', 'ونش', 'ونش شوكة', 'لودر', 'جرار زراعي', 'سائق جرار', 'رخصة قيادة', 'رخصه قياده', 'رخصة تانية', 'رخصة درجة تانية',
  'نجار', 'النجار', 'نجارة', 'النجارة', 'حدادة', 'الحدادة', 'تركيبات', 'مراقب فحص', 'مراقبة فحص', 'فحص نهائي', 'مجالي فحص', 'سباك', 'سباكة', 'السباكة', 'تسليك مجاري', 'مجاري', 'محارة', 'نقاشة', 'النقاشة', 'لحام', 'نقاش', 'حداد', 'مبلط', 'جبس بورد', 'جبسوم بورد', 'معمار', 'المعمار', 'مقاول', 'صنايعي', 'صنيعي', 'سنجر', 'خياطة', 'خياط', 'ترزي',
  'مخبوزات', 'مخبز', 'فران', 'جزار', 'جزاره', 'بوفيه', 'كافتيريا', 'كافيهات', 'كافيه', 'اشراف هوس', 'اشراف عمال', 'التحاليل الطبية', 'تحاليل طبية', 'صيانة تكييف', 'صيانة تكييفات', 'الملابس الجاهزة', 'ملابس الجاهزة', 'ملابس جاهزة', 'ملابس جاهزه', 'مكوجي', 'عامل نظافة', 'عامل بوفيه', 'عمال', 'مشرف عمال', 'عامل انتاج', 'انتاج', 'الانتاج', 'خطوط انتاج', 'مشرف تشغيل', 'فني تشغيل', 'مصنع', 'مصانع', 'المصانع',
  'تعبئة', 'تعبئه', 'التعبئة', 'تعبئة وتغليف', 'تعبة وتغليف', 'تعبة وتغاليف', 'تغليف', 'التغليف', 'مراقب جودة', 'مراقبة جودة', 'مراقب جوده', 'مراقبه جوده', 'طباعة', 'الطباعه',
  'فرد امن', 'فرد أمن', 'افراد امن', 'حارس امن', 'حارس', 'حراسة', 'حراسه', 'امن', 'الامن', 'أمن', 'الأمن', 'امن بنات', 'امن وحراسه', 'اشراف امن', 'اشراف امني', 'مشرف امن', 'مدير امن', 'مدير امني', 'مجال الامن',
  'بواب', 'نظافه', 'نظافة', 'النظافة', 'ونضافه', 'نضافه', 'عاملة نظافة', 'عاملة', 'دادة', 'جليسة اطفال', 'جليسة مسنين', 'مربية', 'شغالة في بيوت', 'شغالة في بيت', 'شغالة بيوت', 'شغل بيوت', 'شغل منازل', 'عاملة منزلية', 'خدامة',
  'شيف', 'طباخ', 'طباخة', 'طبخ', 'الطبخ', 'مساعد شيف', 'ستيور', 'ستيوارد', 'ويتر', 'جرسون', 'كوافير', 'حلاق', 'كاشير', 'الكاشير', 'سوبر ماركت', 'سوبرماركت',
  'مترجم', 'مترجمة', 'صحفي', 'صحفية',
  // Night of Dec 23: each was asked for its field again, up to three times.
  'مدرسة', 'مدرسات',
  'النسيج', 'نسيج', 'غزل ونسيج', 'بنزينة', 'البنزينة', 'محطة بنزين', 'محطات بنزين', 'غفير', 'غفره', 'خفير', 'ميكانيك', 'الميكانيك', 'ميكانيكا سيارات', 'الميكانيكية', 'الميكانيكي', 'صيانة سيارات', 'صيانة السيارات',
  'بيبي سيتر', 'بيبي ستر', 'بيبى سيتر', 'رعاية مسنين', 'رعاية المسنين', 'رعاية كبار السن', 'رعاية اطفال', 'مساج', 'babysitter',
  'doctor', 'dentist', 'pharmacist', 'nurse', 'lawyer', 'teacher', 'driver', 'chef', 'waiter', 'security guard', 'cashier',
]);
// Dec 23, 1,850 real messages: named, and answered with the same menu. Read only where no degree is named: «خريجة زراعة» tells what they studied.
const moreOccupations = phraseMatcher(['صيانة', 'جودة', 'مراقبة الجودة', 'محل ملابس', 'مصنع ملابس', 'مطاعم وكافيهات', 'كبابجي', 'مشويات', 'اخصائي اجتماعي', 'اخصائية اجتماعية', 'اخصائي نفسي', 'علم نفس', 'زراعة', 'زراعه', 'مستشفي', 'مستشفيات', 'عيادة', 'عيادات', 'بريستا', 'تعقيم', 'خياطه', 'ترزى', 'تشطيب', 'تشطيبات', 'بترول', 'البترول', 'اغسل صحون', 'غسيل صحون']);
/** A craft named with an engineering word («لحام كهرباء») is still a craft; «مهندس كهرباء» is not. */
const craft = phraseMatcher(['ميكانيكا سيارات', 'ميكانيكا السيارات', 'صيانة سيارات', 'صيانة السيارات', 'كهرباء سيارات', 'لحام', 'نجار', 'سباك', 'حداد', 'نقاش', 'مبلط', 'صنايعي', 'فني', 'كهربائي', 'ميكانيكي']);
/** Care, health, teaching and law: a served word next to one of these («مشرفة باص مدرسة», «ممرضة في الأمن») does not make it a served field. */
const notServed = phraseMatcher(['دكتور', 'دكتوره', 'طبيب', 'طبيبة', 'تمريض', 'التمريض', 'ممرض', 'ممرضة', 'صيدلي', 'صيدلانية', 'جليسة', 'جليسة مسنين', 'جليسة اطفال', 'شغالة في بيوت', 'شغالة في بيت', 'شغالة بيوت',
  'شغل بيوت', 'شغل منازل', 'عاملة منزلية', 'مشرفة باص', 'مشرف باص', 'باص مدرسة', 'كوافير', 'حلاق', 'محامي', 'محامية', 'مدرس', 'مدرسة لغة', 'معلم', 'معلمة', 'رعاية مسنين', 'رعاية اطفال', 'بيبي سيتر', 'بنزينة', 'البنزينة', 'محطة بنزين']);
/** These contain a served word («مهندس زراعي», «امين …») and are none of the fields. */
const neverField = phraseMatcher(['امين شرطة', 'مهندس زراعي بيطري']);
const words = (text: string) => normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/gu, ' ').trim();
/** What they want to do, without what they studied or where they worked. A technical diploma is a degree, not a trade: «معهد فني تجاري» still asks for any office job. */
function wishOf(text: string): { plain: string; work: string; wish: string; bare: string } {
  const plain = words(text);
  // A driving licence next to a degree is one more detail; alone, or with «سواق», it is the job.
  const work = (/(?:^| )(?:دبلوم|بكالوريوس|ليسانس|موهل)(?: |$)/u.test(plain) ? plain.replace(/(^| )رخصه (?:ال)?قياده(?: \S+)?(?= |$)/gu, '$1') : plain).replace(/(^| )(معهد|دبلوم|ثانوي|موهل|تعليم|بكالوريوس) (?:فني|فنيه|صنايع|صناعي)(?= |$)/gu, '$1$2');
  // «عامل» alone is a job; «عامل ايه» is a greeting.
  // «السوبرماركت», «اوامن», «والملابس»: the article or the conjunction is glued. «مش شرط سواق» asks for nothing.
  const wish = work.replace(/(^| )(?:مش|مو) (?:شرط|لازم)(?: يكون| تكون)? \S+/gu, '$1')
    // «شغال في مستشفى ٥ سنين» names where, not what.
    .replace(/(^| )((?:و|انا )?(?:شغال|شغاله|بشتغل|اشتغلت|كنت|خبره)(?: \S+){0,3}? (?:في|ف|ب)) (?:ال)?(?:مستشفي|مستشفيات|عياده|عيادات|مصنع|محل)(?= |$)/gu, '$1$2');
  return { plain, work, wish, bare: wish.replace(/(^| )(?:و|او|ب|ل)?ال(?=\p{L}{3})/gu, '$1').replace(/(^| )(?:او|و|ب)(?=\p{L}{3})/gu, '$1') };
}
const WORKER_PLAIN = /^(?:(?:انا|شغل|عايز شغل|عايزه شغل|عاوز شغل|بدور علي شغل) )?عامل(?:ه)?(?: (?:في|ف) .+)?$/u;
const DEVICE_REPAIR = /(?:^| )(?:موبايل|موبايلات|لابتوب|لاب|كمبيوتر|هارد|هاردات|اسنان|طبيه)(?: |$)/u;
/** Crafts with no vacancies to search: «فني جبس بورد» is told so, not offered factory work. */
const OTHER_CRAFT = /(?:^| )(?:و|او|ال)*(?:المونتال|الومنتال|الوميتال|الوميتا|الومونتال|الومنيوم|المونيوم|موبايل|موبايلات|لابتوب|لاب|كمبيوتر|هارد|هاردات|اسنان|طبيه|نقاش\S*|دهان\S*|جبس|جبسوم|محار\S*|مبيض|سيراميك|مبلط|تركيبات|تحاليل|اشعه|معمل|مختبر|تخدير|عمليات)(?: |$)/u;
const OTHER_SECURITY = /(?:^| )(?:و|ال)*(?:سلامه|صناعي|معلومات|سيبراني|غذائي)(?: |$)/u;
type Said = ReturnType<typeof wishOf>;
const says = (phrases: string[], unless?: RegExp) => { const match = phraseMatcher(phrases); return ({ wish, bare }: Said) => !unless?.test(wish) && (match(wish) || match(bare)); };
/** #146: how the campaign's customers wrote these fields. The named job first, the whole field last; read after the served fields above. */
const workerFields: [Field, (said: Said) => boolean][] = [
  [{ track: 'driving', roleId: 'drv_heavy' }, says(['ونش', 'ونش شوكة', 'لودر', 'كلارك', 'جرار زراعي', 'سائق جرار', 'معدات ثقيلة'])],
  [{ track: 'driving', roleId: 'drv_delivery' }, says(['توصيل', 'دليفري', 'ديليفري', 'delivery', 'طيار', 'مندوب شحن', 'مندوب تسليم', 'مندوب توزيع'])],
  [{ track: 'driving', roleId: 'drv_driver' }, says(['سواقه', 'سواق', 'سائق', 'سايق', 'شغل بالسيارة', 'شغل بسيارتي', 'بعربيتي', 'بسيارتي', 'شغل بعربية', 'رخصة قيادة', 'رخصة تانية', 'رخصة درجة تانية', 'رخصة مهنية', 'driver'])],
  [{ track: 'security', roleId: 'sec_supervisor' }, says(['اشراف امن', 'اشراف امني', 'مدير امني', 'مشرف امني'], OTHER_SECURITY)],
  [{ track: 'security', roleId: 'sec_guard' }, says(['امن', 'حراسة', 'حارس', 'غفره', 'غفير', 'خفير', 'بواب', 'security'], OTHER_SECURITY)],
  [{ track: 'hospitality', roleId: 'hsp_housekeeping' }, says(['هاوس', 'هاوس كيك', 'اشراف هوس', 'هوس كيبنج', 'خدمة الغرف', 'خدمة الغرفة', 'خدمة غرف', 'اغسل صحون', 'غسيل صحون', 'ستيور', 'housekeeping'])],
  [{ track: 'hospitality', roleId: 'hsp_chef' }, says(['طبخ', 'طباخ', 'شيف', 'مخبوزات', 'مخبز', 'فران', 'جزاره', 'جزار', 'مشويات', 'كبابجي', 'chef'])],
  [{ track: 'hospitality', roleId: 'hsp_cashier' }, says(['كاشير', 'سوبر ماركت', 'سوبرماركت', 'cashier'])],
  [{ track: 'hospitality', roleId: 'hsp_waiter' }, says(['ويتر', 'باريستا', 'بريستا', 'بارستا', 'جرسون', 'كافيه', 'كافيهات', 'كافتيريا', 'كابتن صالة', 'waiter'])],
  [{ track: 'hospitality', roleId: null }, says(['مطعم', 'مطاعم', 'فندق', 'فنادق', 'اغذية ومشروبات', 'الأغذية والمشروبات', 'hotel', 'hotels', 'restaurant'])],
  [{ track: 'services', roleId: 'srv_office_boy' }, says(['بوفيه', 'اوفيس بوي'])],
  [{ track: 'services', roleId: 'srv_cleaner' }, says(['نظافه', 'نضافه', 'ونضافه', 'تنظيف', 'تنضيف'])],
  [{ track: 'trades', roleId: 'trd_welder' }, says(['لحام', 'حدادة', 'حداد'])],
  [{ track: 'trades', roleId: 'trd_carpenter' }, says(['نجارة', 'نجار'])],
  [{ track: 'trades', roleId: 'trd_plumber' }, says(['سباكة', 'سباك', 'تسليك مجاري', 'مجاري'])],
  [{ track: 'trades', roleId: 'trd_hvac' }, says(['تكييف', 'تكييفات', 'تبريد وتكييف'])],
  [{ track: 'trades', roleId: 'trd_electrician' }, says(['كهرباء', 'كهربا', 'كهربائي', 'كهربائى'])],
  [{ track: 'trades', roleId: 'trd_mechanic' }, says(['ميكانيك', 'ميكانيكا', 'ميكانيكي', 'الميكانيكية', 'صيانة'], DEVICE_REPAIR)],
  [{ track: 'trades', roleId: 'trd_quality' }, says(['جودة', 'مراقب فحص', 'مراقبة فحص', 'فحص نهائي', 'مجالي فحص'])],
  // #164. A garment factory by name counts; «ملابس» alone is a shop as often as a factory, so it is asked about.
  [{ track: 'trades', roleId: 'trd_sewing' }, says(['خياطة', 'خياط', 'ترزي', 'ترزى', 'سنجر', 'حياكة', 'مكن اوفر', 'مكنة اوفر', 'اوفرلوك', 'مكواة', 'مكوجي', 'ملابس جاهزة', 'ملابس الجاهزة', 'مصنع ملابس', 'مصانع ملابس', 'مصانع الملابس', 'تصنيع ملابس', 'تصنيع الملابس'])],
  // #165. After the machines' mechanic and before «مصنع»: «مصنع نسيج» is weaving.
  [{ track: 'trades', roleId: 'trd_weaving' }, says(['نسيج', 'نساج', 'نساجين', 'غزل ونسيج', 'الغزل والنسيج', 'مصنع غزل', 'مصانع غزل', 'مصانع الغزل'])],
  [{ track: 'trades', roleId: 'trd_production' }, says(['انتاج', 'مشرف تشغيل', 'مصنع', 'مصانع', 'عمال', 'تعبئة', 'تعبة وتغليف', 'تعبة وتغاليف', 'تغليف'])],
  [{ track: 'trades', roleId: null }, says(['فني', 'فنيين', 'صنايعي', 'صنيعي'], OTHER_CRAFT)],
];
/** The menu names two jobs in these lines: whoever writes the line back gets the whole field, not its first word. */
const MENU_LINES: readonly [Field, (text: string) => boolean][] = [
  [{ track: 'driving', roleId: null }, phraseMatcher(['سواقة وتوصيل'])], [{ track: 'hospitality', roleId: null }, phraseMatcher(['مطاعم وكاشير', 'مطاعم وفنادق'])],
  [{ track: 'trades', roleId: null }, phraseMatcher(['فنيين وعمال إنتاج'])],
];
function workerFieldOf(text: string): Field | undefined {
  if (notServed(text) || neverField(text)) return undefined;
  const said = wishOf(text);
  return workerFields.find(([, matches]) => matches(said))?.[0] ?? (WORKER_PLAIN.test(said.work) ? { track: 'trades', roleId: 'trd_production' } : undefined);
}
/** An occupation none of Sanad's fields holds. */
export const outsideCurrentFields = (text: string): boolean => {
  const { plain, wish, bare } = wishOf(text);
  if (!(neverField(wish) || otherOccupations(wish) || !/(?:^| )(?:و|ب)?(?:دبلوم|بكالوريوس|ليسانس|ليسان|موهل|خريج|خريجه|حاصل|حاصله|كليه|معهد|لابتوب|لاب|كمبيوتر|هارد|هاردات|موبايلات|مهندس|مهندسه|هندسه)(?: |$)/u.test(plain) && (moreOccupations(wish) || otherOccupations(bare) || moreOccupations(bare)))) return false;
  const served = searchChoices(text).field;
  return !(served && (WORKER_TRACKS.has(served.track) || served.roleId === 'scm_worker'));
};

/** The served field a short phrase names, or undefined. */
function fieldOf(text: string): Field | undefined {
  // «تغطي تكاليف المعيشة» is no cost accounting.
  const line = MENU_LINES.find(([, matches]) => matches(text))?.[0];
  if (line) return line;
  const title = words(text).replace(/(^| )(?:ب)?تكاليف (?:ال)?(?:معيشه|حياه|عيشه|بيت)(?= |$)/gu, '$1')
    .replace(/(^| )ال(?=مبيعات|محاسب|تسويق|مشتريات|مخازن|مهندس)/gu, '$1')
    .replace(/(^| )مهندسه /gu, '$1مهندس ').replace(/(^| )(مدني|معماري)ه(?= |$)/gu, '$1$2');
  // Fallback only: «السكرتاريه» / «إدخال البيانات» name a role with the article on every word (campaign 2026-12-22).
  const bare = title.replace(/(^| )ال(?=\p{L}{3})/gu, '$1');
  // «والمبيعات», «وخدمة العملاء»: the conjunction is glued to the next field.
  const split = title.replace(/(^| )و(?=\p{L}{4})/gu, '$1و ');
  // «بخدمة العملاء», «اوالمخازن», «للمبيعات».
  const glued = title.replace(/(^| )(?:او|و|ب|ل|ف)?(?:ال|لل)(?=\p{L}{3})/gu, '$1').replace(/(^| )(?:او|و|ب|ل|ف)(?=\p{L}{4})/gu, '$1');
  for (const candidate of new Set([/تكاليف/u.test(title) ? text : title, title, bare, split, glued])) {
    const roleId = classifyRole(candidate);
    // «مش شرط سواق», «ممرضة … أمن»: a worker's job is read from what they want, not from every word they wrote.
    if (roleId && !(WORKER_TRACKS.has(SANAD_ROLES[roleId].track) && !workerFieldOf(text) && (notServed(text) || classifyRole(wishOf(text).wish) !== roleId))) return { track: SANAD_ROLES[roleId].track, roleId };
  }
  return fields.find(([, matches]) => matches(text) || matches(split) || matches(glued))?.[0] ?? workerFieldOf(text);
}

// «غير التسويق والمبيعات», «مش عاوزة مبيعات», «مبيعات لا» (campaign 2026-12-22: they got sales and marketing jobs).
const NEGATOR = /(^| )و?(?:مبعرفش|مابعرفش|ما بعرفش|معرفش|مليش|ماليش|غير|بدون|بلاش|بره|برا|بعيد عن|ماعدا|معدا|ما عدا|الا|مش(?: (?:عايز|عاوز|عايزه|عاوزه|عوزه|حابب|حابه|بحب|هينفع))?)(?: (?:في|ف|مجال|شغل|حاجه|اي|خالص|نهائي|فيها|فيه|اشتغل|اشتغلت|يكون|تكون))*((?: \S+){1,4})/gu;
function splitNegated(text: string): { rest: string; excluded: SanadTrack[]; roleIds: SanadRoleId[] } {
  const excluded = new Set<SanadTrack>(), roleIds = new Set<SanadRoleId>();
  const strip = (list: string[]): number => {
    let used = 0;
    while (used < list.length) {
      const one = list[used].replace(/^و(?=\p{L}{4})/u, ''), two = list.slice(used, used + 2).join(' ').replace(/^و(?=\p{L}{4})/u, '');
      if (used > 0 && ['و', 'او', 'ولا'].includes(list[used])) { used++; continue; }
      const single = fieldOf(one), pair = !single && list.length > used + 1 && !fieldOf(list[used + 1]) ? fieldOf(two) : undefined;
      const hit = single ?? pair;
      // «غير المحاماه سكرتارية»: the next field belongs to the exclusion only when «و» or «أو» joins it.
      if (!hit || used > 0 && !/^و/u.test(list[used]) && !['و', 'او', 'ولا'].includes(list[used - 1])) break;
      excluded.add(hit.track); if (hit.roleId) roleIds.add(hit.roleId); used += single ? 1 : 2;
    }
    return used;
  };
  // «مش عايز غير مبيعات» asks for sales only.
  let rest = words(text).replace(/(^| )(?:مش|ما) (?:عايز|عاوز|عوز)\S* (?:\S+ )?(?:غير|الا) /gu, '$1').replace(NEGATOR, (all: string, lead: string, tail: string) => {
    const list = tail.trim().split(' '), used = strip(list);
    return used ? `${lead}${list.slice(used).join(' ')}` : all;
  });
  const trailing = /(?:^| )((?:\S+ )?\S+) لا$/u.exec(rest);
  if (trailing) {
    const list = trailing[1].split(' ').filter(w => w !== 'لا'), used = strip(list.length === 2 && fieldOf(list[1]) ? list.slice(1) : list);
    if (used) rest = rest.slice(0, trailing.index).trim();
  }
  return { rest, excluded: [...excluded], roleIds: [...roleIds] };
}

/** The words say which job is wanted: field, place, exclusion, home work, any work or a first job. */
export function saysSearch(text: string): boolean {
  if (anyWork(text) || starter(text)) return true;
  const { field, place, excluded } = searchChoices(text);
  return !!(field || place || excluded);
}

/** «شوفلي كاشير», «عندكم شغل», «في سوهاج», «كاشير»: a search in so many words, also from whoever said no to the consent, for it needs none. «ساكن في سوهاج», a degree and «مش عايز شغل» are not. */
export function asksForWork(text: string): boolean {
  const value = words(text), { field, place } = searchChoices(text), named = !!(field || place);
  if (value.split(' ').length > 14 || / (?:مش|مو|لا) (?:عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه|بدور) | (?:ساكن|ساكنه|عايش|عايشه|عنواني|اسمي) /u.test(` ${value} `)) return false;
  return (named || / \S{0,2}(?:شغل|شغلانه|وظيفه|وظايف|وظائف|فرصه|فرص) /u.test(` ${value} `))
      && (/ [وف]?(?:عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه|نفسي|ا?شوف\S*|[اتب]?ت?دور\S*|هات\S*|ا?بعت\S*|جيب\S*|وريني|عندك\S*|معاك\S*) /u.test(` ${value} `) || /^(?:(?:طب|طيب|هو) )?(?:في|فيه) /u.test(value) && !experienceDetail(text))
    || named && value.split(' ').length <= 3 && !experienceDetail(text);
}

/** Recognise an opening self-description without routing ads or questions as candidates. */
export function startsWithJobDetails(input: string): boolean {
  if (/[?؟]|(?:^|\s)(?:مطلوب|مطلوبه|نبحث|نعلن|للعمل|للتقديم|hiring|wanted)(?=\s|$)/iu.test(normalizeText(input))) return false;
  const { field, place } = searchChoices(input);
  return !!(field || outsideCurrentFields(input)) && (!!place || /(?:^|\s)(?:انا|مجالي|خبرتي|شغال|شغاله|خبره)(?:\s|$)/u.test(normalizeText(input)));
}

export interface SearchChoices extends Partial<Pick<JobSearch, 'field' | 'place' | 'languages' | 'arabicOnly'>> {
  excluded?: SanadTrack[]; abroad?: boolean;
  /** «بوفيه بس مش نظافة»: one job of the field they want is turned down, not the field. */
  notRoles?: SanadRoleId[];
}
export function searchChoices(input: string): SearchChoices {
  // «مدنيه بدر» is the city of Badr, not civil engineering (campaign 2026-12-22).
  const text = stripContacts(input).replace(/(^|\s)(?:ال)?(?:مرتبات|رواتب)(?=\s+(?:\S+\s+)?(?:كام|بكام|[اإ]يه|قد|قليل[هة]|ضعيف[هة]|وحش[هة]|عالي[هة]|كويس[هة]|حلو[هة]|بتبد[اأ]|بتوصل)(?:\s|[?؟]|$))|(^|\s)(?:كام|[اإ]يه)\s+(?:ال)?(?:مرتبات|رواتب)(?=\s|[?؟]|$)/gu, '$1$2 ').replace(/(^|\s)مدني[هة]\s+(?=(?:ال)?(?:بدر|نصر|سلام|عبور|شروق|رحاب|سادات|عاشر|[اأ]كتوبر|زايد)(?:\s|$))/gu, '$1مدينة ');
  // «المرتبات كام», «المرتبات قليلة» ask about pay; «شغل مرتبات» is the payroll job.
  const { rest, excluded, roleIds } = splitNegated(text);
  const named = neverField(text) ? undefined : fieldOf(excluded.length ? rest : text);
  const field = named?.track === 'engineering' && craft(text) && !/مهندس|هندس/u.test(words(text)) ? workerFieldOf(excluded.length ? rest : text) : named;
  const { place, abroad } = customerPlace(text);
  const choices: SearchChoices = {};
  if (field && !excluded.includes(field.track)) choices.field = { ...field };
  // «انا مش مندوب انا مدير مبيعات» turns down one job, not the field.
  else if (field?.roleId && field.track === 'sales' && field.roleId !== 'sales_rep' && outdoorWork.test(words(text)) && !coordination.test(words(text))) {
    excluded.splice(excluded.indexOf('sales'), 1); choices.field = { ...field };
  }
  else if (field?.roleId && WORKER_TRACKS.has(field.track) && !roleIds.includes(field.roleId) && roleIds.some(id => SANAD_ROLES[id].track === field.track)) {
    excluded.splice(excluded.indexOf(field.track), 1); choices.field = { ...field };
    choices.notRoles = roleIds.filter(id => SANAD_ROLES[id].track === field.track);
  }
  // «مبيعات إن دور»: a shop or a showroom, never the street.
  if (choices.field?.roleId === 'sales_rep' && indoorWork(words(text))) choices.field = { ...choices.field, roleId: 'sales_retail' };
  if (place) choices.place = place;
  if (abroad) choices.abroad = true;
  if (excluded.length) choices.excluded = excluded;
  if (arabicOnly(text)) choices.arabicOnly = true;
  else {
    const languages = titleSpecializations(rest).filter(id => id.startsWith('lang_'));
    if (languages.length) choices.languages = languages;
  }
  return choices;
}

const noEnglish = /^ (?:عايز |عايزه |عاوز |عاوزه |محتاج |محتاجه |ممكن |ياريت |ياريت في |يكون |بس )?(?:حاجه |شغل |شغل ب|مجال |في |في مجال )?(?:ال|بال|ب|ل)?(?:لغه |لغه ال)?(?:عربي|عربيه بس)(?: بس| لو سمحت| فقط)? $| (?:اكونت|كول سنتر|خدمه عملاء) (?:ال|بال)?عربي(?= )| (?:(?:كله|كلها|كلو|كلهم) (?:ب|بال)?(?:انجليزي|انجليزيه|انجلش|انجليش)|(?:ال)?(?:انجليزي|انجليزيه|انجليزيتي|انجلش|انجليش)(?: \S+)? (?:ضعيف|ضعيفه|صفر|وحش|وحشه|مش قوي|مش كويس)|(?:بدون|من غير|مش|بلاش|مليش في|ماليش في|معيش|معييش|مبعرفش|مش بفهم|مش بعرف|مش هستخدم|مش عندي)(?: \S+)? (?:ال|بال|ب)?(?:انجليزي|انجليزيه|انجلش|انجليش|انجلوش|لغه|لغات)|شغلي كله عربي|بالعربي|عربي بس|عربي فقط|فقط عربي|(?:خدمه|كول سنتر|شات) \S*\s?عربي\S*|كول سنتر ب?عربي|لغه عربيه|(?:ضعيف|ضعيفه|مش كويس|مش كويسه|مش قوي)(?: جدا| شويه)? (?:في |ف )?(?:ال)?(?:لغه )?(?:ال)?(?:انجليزي|انجليزيه|انجلش|انجليش|لغات|لغه)) /u;
// Up to five words between the refusal and the work, never across «بس عايز …».
const turnsDown = (work: string): RegExp => new RegExp(`(?:^| )و?(?:مش|بلاش|غير|بدون|ولا|مو|ليس|ليست)(?: (?:عايز|عاوز|عوز|حابب|حابه|بحب|بفضل|هينفع|ينفع|محتاج)\\S*)?(?: (?!لاقي|غير|الا|عايز|عاوز|عوز|بس|لكن|انا|انام|اقعد|ابقي|نبقي|اترمي|بعيد|شرط|مشكله|فارق|لازم|هيفرق)\\S+){0,4}? (?:و|ب|ف|ل)?(?:ال)?(?:${work})(?: |$)`, 'u');
const OUTDOOR_WORDS = 'مندوب\\S*|شارع|ميداني\\S*|مبيعات خارجي\\S*|خارج (?:ال)?(?:مكان|مكتب|شركه|محل)';
const outdoorWork = turnsDown(OUTDOOR_WORDS), targetWork = turnsDown('تارجت|تارجيت|تارقت|target'), coordination = turnsDown('منسق مبيعات|منسقه مبيعات');
/** «مبيعات إن دور», «مبيعات ثابته في مكان مش متنقله» (Dec 23): the outdoor jobs are what they do not want. */
const indoorWork = (said: string): boolean => !/(?:^| )(?:اوت ?دور|outdoor|out door)(?: |$)/u.test(said)
  && (/(?:^| )(?:ان ?دور|indoor|in door)(?= |$)|(?:^| )مبيعات (?:\S+ )?داخلي\S*(?= |$)/u.test(said) || /(?:^| )(?:مبيعات|سيلز|sales)(?= |$)/u.test(said)
    && /(?:^| )(?:مش|غير|بدون|من غير|بلاش) (?:متنقل\S*|متحرك\S*|تنقل|نزول|لف)(?= |$)|(?:^| )(?:ثابت\S* في مكان|مكان ثابت|جوه (?:ال)?(?:محل|فرع|معرض)|داخل (?:ال)?(?:محل|فرع|معرض))(?= |$)/u.test(said));
const OUTDOOR_ROLES: readonly SanadRoleId[] = ['sales_rep', 'sales_medical_rep', 'sales_real_estate'];
/** The kinds of work they turn down, for the rest of the chat. Campaign 2026-12-23: «مش عايزه مندوب ولا حاجه في الشارع» was «noted», and the three
 * free matches were all outdoor sales. */
export function ruledOut(text: string, onCard: readonly SanadRoleId[] = []): Avoid | null {
  if (/[?؟]/u.test(text)) return null;
  // «لا مندوب مبيعات» under a card that says «مندوب مبيعات» turns it down; anywhere else «لا، مبيعات» asks for it.
  const no = /^لا (?!.* بس$)(.+)$/u.exec(words(text))?.[1], named = no && !NEGATED.test(no) ? searchChoices(no).field : undefined;
  if (named?.roleId && onCard.includes(named.roleId) && no!.split(' ').length <= 3 && !/^(?:انا|شغلي|مجالي|عايز|عاوز|عوز|بدور|محتاج)/u.test(no!)
    && (named.track !== 'sales' || outdoorWork.test(`مش ${no}`))) return ruledOut(`مش ${no}`);
  const said = words(text), outdoor = outdoorWork.test(said) || indoorWork(said), target = targetWork.test(said);
  // «مش عايز مندوب مبيعات» leaves the shop and the office; «مش عايز مبيعات ولا مندوب» leaves nothing of the field.
  const tracks = searchChoices(outdoor ? said.replace(/(?:^| )(?:و|ال)*مندوب\S*(?: (?:ال)?مبيعات)?(?= |$)/gu, ' ') : text).excluded ?? [];
  if (target && !tracks.includes('sales')) tracks.push('sales');
  // Selling by phone is filed under customer service; «مش عايزة مبيعات» turns it down too.
  const roleIds: SanadRoleId[] = [...outdoor ? OUTDOOR_ROLES : [], ...target || tracks.includes('sales') ? ['cs_telesales' as const] : [], ...coordination.test(said) ? ['sales_coordinator' as const] : [], ...searchChoices(text).notRoles ?? []];
  const english = arabicOnly(text);
  return tracks.length || roleIds.length || english ? { ...(tracks.length ? { tracks } : {}), ...(roleIds.length ? { roleIds } : {}), ...(english ? { english } : {}) } : null;
}
const NEGATED = /(?:^| )(?:مش|بلاش|غير|بدون|ولا)(?: |$)/u;
export const addAvoid = (a: Avoid | null | undefined, b: Avoid): Avoid => ({ tracks: [...new Set([...a?.tracks ?? [], ...b.tracks ?? []])],
  roleIds: [...new Set([...a?.roleIds ?? [], ...b.roleIds ?? []])], ...(a?.english || b.english ? { english: true } : {}) });
export const avoidsRole = (avoid: Avoid | null | undefined, roleId: SanadRoleId): boolean => !!avoid?.roleIds?.includes(roleId) || !!avoid?.tracks?.includes(SANAD_ROLES[roleId].track);
/** A job they already turned down is no suggestion, however well it matches. */
export const avoidsJob = (avoid: Avoid | null | undefined, job: Pick<SanadMatchJob, 'roleId' | 'track' | 'title'>): boolean => !!avoid
  && (!!job.track && !!avoid.tracks?.includes(job.track) || !!job.roleId && !!avoid.roleIds?.includes(job.roleId) || !!avoid.english && titleAsksEnglish(job.title));
/** «كول سنتر عربي», «مش بفهم انجليزي», «من غير لغات». */
export const arabicOnly = (text: string): boolean => noEnglish.test(` ${words(text)} `);

const anyWorkPhrase = phraseMatcher(['اي حاجه', 'اي حاجة', 'اي شغل', 'اي شغلانه', 'اي شغلة', 'اي وظيفه', 'اي وظيفة', 'اي وظايف', 'اي مجال', 'اي فرصه', 'اي فرصة',
  'اي عمل', 'اي مهنه', 'اي مهنة', 'اي شي', 'اوافق ع اي', 'موافق ع اي', 'ع اي', 'مجال معين', 'المجال مش فارق', 'مش فارق المجال', 'مش هيفرق المجال', 'مش هايفرق المجال',
  'ليس لي مجال', 'مليش مجال', 'ماليش مجال', 'معنديش مجال', 'مش محدد مجال', 'المهم اشتغل', 'المهم احصل علي عمل', 'المهم شغل', 'المهم الشغل', 'المهم الاقي شغل', 'مش فارقه', 'كل المجالات', 'جميع المجالات', 'اي شغل متاح', 'شوفلي حاجه', 'حاجه مناسبه', 'حاجه منسبه', 'حاجه تناسبني', 'شغلانه مناسبه', 'any job', 'anything']);
const newStarter = phraseMatcher(['معنديش خبره', 'معنديش خبرة', 'ماعنديش خبره', 'ما عنديش خبره', 'مفيش خبره', 'من غير خبره', 'بدون خبره', 'اول مره اشتغل', 'اول مرة', 'أول مرة اشتغل',
  'مشتغلتش قبل كده', 'مشتغلتش قبل كدة', 'ماشتغلتش قبل كده', 'اكتساب خبره', 'حديث التخرج', 'حديثة التخرج', 'لسه متخرج', 'لسه بدرس', 'فريش', 'مبتدا', 'مبتدئ', 'مبتدئة', 'مبتدأ', 'ست بيت', 'ربه منزل', 'ربة منزل', 'ربه بيت',
  'طالب', 'طالبه', 'طالبة', 'من غير موهل', 'من غير مؤهل', 'بدون موهل', 'مش معايا موهل', 'مش معايا مؤهل', 'معيش موهل', 'معييش موهل', 'معنديش موهل', 'موهل متوسط', 'مؤهل متوسط', 'موهل عالي', 'مؤهل عالي', 'موهل فوق متوسط', 'المؤهل ابتدائي', 'المؤهل اعدادي', 'ابتدائيه', 'محو اميه', 'دبلوم', 'شهاده ثانويه', 'ثانويه عامه', 'معايا ثانويه', 'شهاده اعداديه', 'بكالوريوس', 'ليسانس', 'خريج', 'خريجه', 'خريجة', 'تعليم متوسط', 'معهد فني', 'شغل حكومي', 'وظيفه حكوميه']);
/** No particular field («أي حاجة»), or a first job: Sanad searches the fields that take beginners. */
export const anyWork = (text: string): boolean => anyWorkPhrase(text);
export const starter = (text: string): boolean => newStarter(text);
/** «عندي خبرة 5 سنين في شغل المحاسبة», «محاسب تكلفة خبرة سنتين», «بعرف ازاي اتعامل مع العملاء»: they tell us their work. «تكلفة», «مساعدة» and «ازاي» inside it ask nothing. */
export const tellsWork = (text: string): boolean => {
  const said = words(text).replace(/(?:^| )(?:و)?(?:بعرف|عارف|عارفه|اعرف|اتعلمت|تعلمت) (?:ازاي|كيف)(?= |$)/gu, ' بعرف')
    // «الجيميل مش شغال» is about the mail, not about their work.
    .replace(/(?:^| )(?:ال)?(?:جيميل|ايميل|ميل|gmail|email|لينك|رابط|موقع|نت|موبايل|تليفون|رقم|واتس\S*|اكونت) (?:مش|مو|ما) شغال\S?(?= |$)/gu, ' ').trim();
  return !/[?؟]/u.test(text) && !/^(?:how|what|why|when|where|who|is|are|do|does|can) /iu.test(said) && said.split(' ').length >= 3 && (experienceDetail(said) || !!searchChoices(text).field)
    && !/(?:^| )(?:و|ب)?(?:بكام|كام|(?:ال)?سعر\S*|(?:ال)?اسعار|ايه|اي|ليه|فين|امتي|هل|ازاي|ازي|كيف|ممكن|اشترك\S*|(?:ال)?اشتراك|مجاني|مجانا|ببلاش|بفلوس|(?:ال)?فلوس|رسوم|ادفع|وضحلي|يعني|مش فاهم\S*|عايز اعرف|عايزه اعرف)(?= |$)/u.test(said);
};
/** Years, degree, age or conditions: something a CV would say, so it is kept for the analysis. */
export const experienceDetail = (text: string): boolean => /(?:^| )(?:و|ب)?(?:خبره|خبرتي|خبراتي|سنين|سنه|سنوات|سنتين|شهور|اشتغلت|بشتغل|شغال|شغاله|كنت|خريج|خريجه|بكالوريوس|ليسانس|دبلوم|موهل|موهلي|جامعه|كليه|معهد|كورس|كورسات|بعرف|بجيد|excel|word|السن|سني|متزوج|متزوجه|اعزب|مرتب|راتب|ساعات|مسائي|مسائيه|صباحي|بارت|experience|years?|graduate|bachelor)(?: |$)|\p{N}(?:سنه|سنين|سنوات|س)(?: |$)/u.test(` ${words(text)} `);
/** «الخبره 10 سنين», «لا خبره 10»: only their years, nothing else. */
export function statedYears(text: string): number | null {
  // «خبرتي ١٠ سنين؟» asks and «… ❌» refuses: neither states it.
  if (/[?؟❌✖✗]/u.test(text)) return null;
  const t = words(text);
  const years = Number((/^(?:لا )?(?:انا )?(?:(?:عدد )?سنين )?(?:ال)?(?:خبره|خبرتي)(?: (?:هي|بس|حوالي))? (\d{1,2}) ?(?:سنين|سنه|سنوات|عام)?(?: بس)?$/u.exec(t)
    ?? /^(?:لا )?(?:انا )?(?:عندي )?(\d{1,2}) ?(?:سنين|سنه|سنوات) (?:خبره|خبره بس)$/u.exec(t))?.[1] ?? NaN);
  return years <= 50 ? years : null;
}
const NEVER_WORKED = / و?(?:معنديش|ماعنديش|مفيش|مفيش عندي|من غير|بدون) (?:اي )?(?:خبره|خبرات)| و?(?:مشتغلتش|ماشتغلتش)(?= $| (?:قبل|خالص|ابدا|لسه|فاصل|في حياتي) )| و?(?:اول مره اشتغل|اول شغل) /u;
const YEARS_IN_WORDS: Record<string, number> = { 'ثلاث': 3, 'تلات': 3, 'ثلاثه': 3, 'تلاته': 3, 'اربع': 4, 'اربعه': 4, 'خمس': 5, 'خمسه': 5, 'ست': 6, 'سته': 6, 'سبع': 7, 'سبعه': 7,
  'تمن': 8, 'تمان': 8, 'ثمان': 8, 'تماني': 8, 'ثماني': 8, 'تسع': 9, 'تسعه': 9, 'عشر': 10, 'عشره': 10, 'عشرين': 20 };
const NUMBER_WORDS = new RegExp(String.raw` (${Object.keys(YEARS_IN_WORDS).join('|')})(?= (?:سنين|سنوات|سنه|عام) )`, 'gu');
/** Years of work inside a longer text: «محاسب خبرة 4 سنين في القاهرة». An age («عندي 25 سنة») or two different numbers is null. */
export function yearsOfWork(text: string): number | null {
  if (/[?؟]/u.test(text)) return null;
  // A comma ends what was said: «عندي 25 سنة، خبرة ست شهور» is an age and then something else.
  const t = ` ${words(text.replace(/[،,؛;\n]+|\.(?!\d)/gu, ' فاصل '))} `.replace(/ سنتين /gu, ' 2 سنين ').replace(NUMBER_WORDS, (_, word: string) => ` ${YEARS_IN_WORDS[word]}`);
  if (NEVER_WORKED.test(t)) return 0;
  // An age («عندي 25 سنه») is no experience, and years at two jobs are not added up here.
  const said = [...t.matchAll(/ و?(\d{1,2}) ?(?:سنين|سنوات|سنه|عام)(?= )/gu)].map(m => ({ years: Number(m[1]), before: t.slice(0, m.index).split(' ').slice(-6), after: t.slice(m.index + m[0].length) }))
    // «سني 25 سنة، خبرة 3 شهور»: said to be an age, whatever comes after it.
    .filter(one => !/^(?:و|ب)?(?:سني|عمري|السن|سن|العمر|عمر)$/u.test(one.before.at(-1) ?? ''));
  const isAge = ({ before }: typeof said[number]) => /^(?:و?عندي|و?عندى)$/u.test(before.at(-1) ?? '');
  const worked = said.filter(one => !isAge(one)), [only] = worked.length ? worked : said;
  if (!only || worked.length > 1 || !worked.length && said.length > 1 || only.years > 50) return null;
  // Right after the number only: «عندي 25 سنه وعايز شغل» is an age.
  const named = /^ (?:من |في )?(?:ال)?(?:خبره|شغل)(?= |$)(?! (?:\S+ ){0,2}(?:شهر|شهور|اشهر)(?= |$))/u.test(only.after) || !isAge(only) && only.before.some(word => /^(?:و|ب)?(?:خبره|خبرتي|بقالي|اشتغلت|بشتغل|شغال|شغاله)$/u.test(word));
  return named ? only.years : null;
}
/** «هو المتاح شغل ايه», «ايه الوظايف الموجودة»: they want to see the options. */
export const asksWhatIsAvailable = (text: string): boolean => words(text).split(' ').length <= 12
  && / (?:ايه|اي|ايه هي|اية|ايش|هل يوجد|في) (?:ال)?(?:شغل|وظايف|وظيفه|مجالات|المجالات|متاح)| (?:المتاح|الموجود|الموجوده|المتاحه) /u.test(` ${words(text)} `);
/** «من المكتب», «حضوري»: on-site is fine after asking for home work. */
export const onSiteWork = phraseMatcher(['من المكتب', 'حضوري', 'من الشركه', 'من الشركة', 'من مقر الشركة', 'مش لازم من البيت', 'انزل شغل', 'مش من البيت']);
/** «رقم 3», «التانية», «عجبتني الأولى»: a job from the list Sanad just sent. */
export const picksListedJob = (input: string): boolean => { const text = words(input).replace(/(?:^| )(?:ال)?(?:سنه|فرقه|ترم|صف|دفعه|مره|شهاده|لغه) (?:ال)?(?:اولي|اول|تانيه|تاني|تالته|تالت|اخيره|اخير)(?= |$)/gu, ' '); return words(text).split(' ').length <= 12
  && !/ (?:وريني|اشوف|نشوف|شوف|ابعت|ابعتلي) /u.test(` ${words(text)} `) && / (?:رقم [1-9]|الاولي|الاول|التانيه|التاني|التالته|التالت|الاخيره|الاخير|دي مناسبه|مناسبه ليا|مناسب ليا|عجبتني|اقدم ازاي|اقدم فين|عايز اقدم|عايزه اقدم|عاوز اقدم) /u.test(` ${words(text)} `); };

/** A number from the fields menu, alone («3») or with details («3 الجيزة»). `alone` numbers count only as an answer to a
 * menu the customer has received; «6 اكتوبر» and «3 سنين خبرة» are never a pick. */
export function menuPick(input: string): { n: number; field: Field; alone: boolean; rest: string } | null {
  const t = normalizeText(input.replace(/[\uFE0F\u20E3]/gu, '')).replace(/[()[\]]/gu, ' ').trim()
    // «وممكن رقم 3», «طب لو 3او 4», «عباره عن رقم 3», «2 أو 9 ممكن».
    .replace(/^(?:["«»'.\-*]|(?:و|ف)?(?:طب|طيب|خلاص|ممكن|عايز|عاوز|عايزه|عاوزه|اختار|هختار|اخترت|لو|او|و|هو|انا|يعني|مثلا|مجال|المجال|عباره عن)|و)?\s*(?:(?:لو|مجال|المجال|عن|في|ممكن)\s+)?(?=(?:و)?(?:رقم\s*)?[1-9](?!\d))/u, '').replace(/^و(?=رقم|[1-9])/u, '')
    .replace(/([1-9])\s*(?:الي|لحد|ل)\s*(?=[1-9](?!\d))/gu, '$1 و')
    .replace(/[\s.\-_،,:/"«»]*(?:ممكن|لو سمحت\S?|من فضلك|ياريت|يا ريت|مثلا|بس|برضه|برضو|تمام)$/u, '');
  if (/^6\s*(?:من\s*)?(?:اكتوبر|october)/u.test(t)) return null;
  const m = /^(?:رقم\s*)?([1-9])(?!\d)[\s.\-_،,:/]*((?:(?:و|او)?\s*[1-9](?!\d)[\s.\-_،,:/]*)*)([^]*)$/u.exec(t);
  if (!m) {
    // «اسكندريه 2»: the same answer with the city first.
    const tail = /^(\D{3,40}?)[\s.\-_،,:/]*(?:رقم\s*)?([1-9])$/u.exec(t), city = tail?.[1].trim();
    // «أكتوبر 6» is the city.
    return !tail || !city || tail[2] === '6' && /اكتوبر$/u.test(city) || city.split(/\s+/u).length > 4 || experienceDetail(city) || !customerPlace(city).place ? null
      : { n: Number(tail[2]), field: { ...MENU_FIELDS[Number(tail[2]) - 1] }, alone: false, rest: city };
  }
  const n = Number(m[1]), rest = m[3].trim();
  if (rest && !customerPlace(rest).place && !fieldOf(rest) && !anyWork(rest) && !homeWork(rest) && !outsideCurrentFields(rest)) return null;
  return { n, field: { ...MENU_FIELDS[n - 1] }, alone: !rest, rest };
}
/** Campaign 2026-12-22: roles a customer without that background can start from when they choose the field themselves.
 * Accounting, tech and engineering are not here: those need a degree or real work in the field. */
const STARTER_ROLES: Partial<Record<SanadTrack, readonly SanadRoleId[]>> = {
  sales: ['sales_rep', 'sales_retail'], customer_service: ['cs_agent', 'cs_telesales'], marketing: ['mkt_social', 'mkt_general'],
  hr_admin: ['adm_office', 'adm_reception', 'adm_data_entry'], supply_chain: ['scm_warehouse', 'scm_worker', 'scm_logistics'],
  security: ['sec_guard', 'sec_cctv'], driving: ['drv_driver', 'drv_delivery'], hospitality: ['hsp_waiter', 'hsp_cashier', 'hsp_housekeeping'], services: ['srv_cleaner', 'srv_office_boy'], trades: ['trd_production'],
};
/** #146: a plumber is offered plumbing, not every trade; a guard also watches cameras and a cleaner also runs the buffet. */
const NEXT_TO: Partial<Record<SanadRoleId, readonly SanadRoleId[]>> = { sec_guard: ['sec_cctv'], sec_cctv: ['sec_guard'], sec_supervisor: ['sec_guard'], srv_cleaner: ['srv_office_boy'], srv_office_boy: ['srv_cleaner'], trd_operator: ['trd_production'] };
export function chosenRoles(field: Field): SanadRoleId[] {
  if (field.roleId && WORKER_TRACKS.has(field.track)) return [field.roleId, ...NEXT_TO[field.roleId] ?? []];
  const starters = STARTER_ROLES[field.track] ?? [];
  return starters.length ? [...new Set([...(field.roleId ? [field.roleId] : []), ...starters])].slice(0, 4) : [];
}
/** The same, for somebody who says it is their work: «أنا محاسب» names a role nobody starts from without the background. */
export function namedRoles(field: Field): SanadRoleId[] {
  const roles = chosenRoles(field);
  return roles.length ? roles : field.roleId ? [field.roleId] : [];
}
/** The answer to «ابعت رقم مجال من دول»: a menu number, a field name or «أي شغل»; a longer text is new experience. */
export function pickedField(text: string): Field | null {
  if (words(text).split(' ').length > 8) return null;
  return menuPick(text)?.field ?? searchChoices(text).field ?? (anyWork(text) ? { ...ANY_FIELD } : null);
}
const homeWork = phraseMatcher(['من البيت', 'من المنزل', 'عن بعد', 'اون لاين', 'اونلاين', 'online', 'remote']);

// In the directory the title is the only reliable positive remote-work signal.
const remoteTitle = phraseMatcher(['remote', 'remotely', 'work from home', 'wfh', 'عن بعد', 'من المنزل', 'من البيت', 'اونلاين']);
const notRemote = phraseMatcher(['not remote', 'non remote', 'no remote', 'hybrid', 'on site', 'onsite', 'ليس عن بعد', 'مش عن بعد', 'مش من البيت', 'مش من المنزل', 'مش اونلاين', 'غير متاح عن بعد']);
export const isRemoteTitle = (title: string): boolean => remoteTitle(title) && !notRemote(title);
/** Needs a pharmacy or science degree: last for someone who just said «مبيعات». */
const medicalSales = /\b(?:medical|pharma\w*)\b|دعايه طبيه|دعاية طبية/iu;
const NOT_ENTRY: ReadonlySet<SanadRoleId> = new Set(['cs_multilingual', 'cs_team_leader', 'cs_technical_support', 'sales_manager', 'sales_medical_rep',
  'sales_key_account', 'hr_manager', 'hr_recruiter', 'hr_specialist', 'adm_project']);
// Titles people treat as one kind of work: a data-entry seeker also wants office and reception jobs, not recruiting.
const FAMILIES: readonly (readonly SanadRoleId[])[] = [
  ['adm_office', 'adm_reception', 'adm_data_entry'], ['hr_specialist', 'hr_recruiter', 'hr_manager'],
  ['sales_rep', 'sales_retail', 'sales_real_estate', 'sales_coordinator'], ['cs_agent', 'cs_telesales'],
  ['mkt_general', 'mkt_digital', 'mkt_social', 'mkt_content'], ['mkt_design', 'mkt_video'],
  ['scm_logistics', 'scm_warehouse', 'scm_supply_chain'], ['scm_warehouse', 'scm_worker'],
  ['sec_guard', 'sec_cctv', 'sec_supervisor'], ['srv_cleaner', 'srv_office_boy'], ['trd_production', 'trd_operator'],
];
const BROAD: ReadonlySet<SanadRoleId> = new Set(['acc_general', 'sales_rep', 'cs_agent', 'mkt_general']);

function roleFits(query: JobSearch, job: SanadMatchJob): boolean {
  if (query.any) return !!job.track && ENTRY_TRACKS.includes(job.track) && !query.excluded?.includes(job.track) && !!job.roleId && !NOT_ENTRY.has(job.roleId)
    && !['mid_3_5', 'senior_5_plus'].includes(job.seniority) && titleSeniority(job.title) !== 'senior';
  if (job.track !== query.field.track) return false;
  const wanted = query.field.roleId;
  return !wanted || BROAD.has(wanted) || job.roleId === wanted
    || (!!job.roleId && FAMILIES.some(family => family.includes(wanted) && family.includes(job.roleId!)));
}
/** Another working language in the title needs the customer to have offered it; English only when they ruled it out. */
function languageFits(query: JobSearch, job: SanadMatchJob): boolean {
  const asked: SanadSkillId[] = [...new Set([...job.specializations, ...titleSpecializations(job.title)])].filter(id => id.startsWith('lang_'));
  return !RARE_LANGUAGE_RE.test(job.title) && !(query.arabicOnly && titleAsksEnglish(job.title))
    && asked.every(id => id === 'lang_english' || !!query.languages?.includes(id));
}

const FOR_SOMEONE = /(?:^| )ل(?:ابني|بنتي|بنت|ولد|اخويا|اختي|اخي|جوزي|زوجي|مراتي|زوجتي|والدي|والدتي|ولدي|ماما|بابا|قريبي|قريبتي|صاحبي|صاحبتي|صديقي|صديقتي|خطيبي|خطيبتي|حد|واحد|واحده)(?= |$)/u;
const SAYS_FEMALE = new RegExp([
  '(?:^| )و?(?:عايزه|عاوزه|محتاجه)(?: \\S+){0,2} (?:شغل|شغلانه|وظيفه|فرصه|عمل|اشتغل)(?= |$)',
  '(?:^| )(?:انا|اني) (?:ست|بنت|انسه|مدام|سيده|ارمله|مطلقه|خريجه|حاصله|طالبه|متزوجه|متجوزه|ربه|ام|موظفه|عامله|سكرتيره|شغاله)(?= |$)',
  '(?:^| )كنت (?:موظفه|عامله|سكرتيره|شغاله|مشرفه|مندوبه|بايعه)(?= |$)',
  '(?:^| )(?:شغل|وظيفه|وظايف|فرصه) (?:للسيدات|للبنات|للستات|سيدات|بنات|ستات)(?= |$)',
  '^(?:انثي|بنت|انسه|ست|(?:عامله|موظفه) \\S+)$', '(?:^| )(?:ربه|ست) (?:منزل|بيت)(?= |$)',
].join('|'), 'u');
const SAYS_MALE = /(?:^| )(?:انا|اني) (?:راجل|رجل|شاب|ولد|ذكر)(?= |$)|^(?:ذكر|راجل|رجل)$|(?:^| )(?:اديت|خلصت|مخلص|منهي|انهيت|معفي)(?: من)? (?:ال)?(?:جيش|تجنيد|خدمه العسكريه|خدمه عسكريه)(?= |$)/u;
/** Said in their own words, or null. The masculine is what most people write whoever they are, so «عايز شغل» says nothing. */
export function saidGender(text: string): PostGender | null {
  const t = words(text);
  if (FOR_SOMEONE.test(t)) return null;
  const female = SAYS_FEMALE.test(t), male = SAYS_MALE.test(t);
  return female === male ? null : female ? 'female' : 'male';
}

/** Broad replies like «محاسب» can also show related vacancies. Keep specific requests narrow. */
export function nearbyJobs(query: JobSearch, jobs: SanadMatchJob[], nowMs: number, holidays: ReadonlySet<string>, anywhere = false): SanadMatchJob[] {
  const { field, place } = query;
  const exact = (job: SanadMatchJob) => Number(!query.any && job.roleId === field.roleId);
  // #165: `anywhere` in Egypt: the governorate must be known, and the nearest comes first.
  const far = new Map(anywhere ? jobs.map(job => [job.vacancyId, placeDistance(place, job.place)]) : []);
  const local = (job: SanadMatchJob) => anywhere ? -far.get(job.vacancyId)! : Number(!!place.governorate && (job.place.governorate === place.governorate || !!job.place.governorates?.includes(place.governorate)));
  // Most of these customers read Arabic only: a title that asks for English comes after the ones that do not.
  const plain = (job: SanadMatchJob) => Number((query.languages?.includes('lang_english') || !titleAsksEnglish(job.title))
    && (field.roleId === 'sales_medical_rep' || !medicalSales.test(job.title)));
  // «ذكور فقط» comes after the posts open to both while we do not know who is asking.
  const open = (job: SanadMatchJob) => Number(!!query.gender || !postGender(job));
  // Same title guards as the CV preview (campaign 2026-12-21): no post sentence as a title, no foreign city in it.
  const found = uniquePosts(jobs.filter(job => job.eligible && !avoidsJob(query.avoid, job) && (!query.gender || (postGender(job) ?? query.gender) === query.gender)
     && roleFits(query, job) && languageFits(query, job)
    && (query.remoteOnly ? isRemoteTitle(job.title) && !job.place.nonEgypt
      : anywhere ? !!far.get(job.vacancyId) : placeMatches(place, { ...job.place, matched: [] }))
    && !titleIsSentence(displayJobTitle(job.title)) && !titleNamesAbroad(job.title) && !isReservedPost(job.title) && !isJobDigest(job.title)
    && !judgeFreshness(job.earliestMs, nowMs, holidays, job.validThroughMs).expired)
    .sort((a, b) => exact(b) - exact(a) || plain(b) - plain(a) || local(b) - local(a) || open(b) - open(a)
      || b.earliestMs! - a.earliestMs! || a.vacancyId.localeCompare(b.vacancyId)), job => job);
  if (!query.any) return found;
  // «أي حاجة»: one from each field in turn, so three call-center posts never hide the rest.
  const byTrack = ENTRY_TRACKS.map(track => found.filter(job => job.track === track));
  return Array.from({ length: Math.max(0, ...byTrack.map(list => list.length)) }, (_, i) => byTrack.flatMap(list => list[i] ?? [])).flat();
}
