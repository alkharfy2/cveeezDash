import { normalizeText } from '@/lib/funnel/arabic';
import { judgeFreshness } from '../jobs/dates';
import { placeMatches, resolvePlace } from '../jobs/places';
import { classifyRole, phraseMatcher, SANAD_ROLES, stripContacts, type SanadTrack } from '../jobs/roles';
import type { SanadMatchJob } from '../match/types';
import { titleIsSentence, titleNamesAbroad } from '../match/requirements';
import type { JobSearch } from './types';

// People often reply with a field, while the vacancy classifier expects a job title.
const fields: [SanadTrack, (text: string) => boolean][] = [
  ['customer_service', phraseMatcher(['الرد على الرسائل', 'ارد على رسايل', 'رد على رسايل', 'رد على الرسائل', 'خدمة عملاء شات'])],
  ['hr_admin', phraseMatcher(['داتا انتري', 'داتا انتري اونلاين'])],
  ['engineering', phraseMatcher(['هندسة', 'الهندسة', 'مهندس', 'مهندسة', 'engineering', 'engineer'])],
  ['accounting', phraseMatcher(['المحاسبة', 'حسابات', 'الحسابات', 'accounting'])],
  ['sales', phraseMatcher(['المبيعات', 'مبيعات', 'سيلز', 'sales'])],
  ['customer_service', phraseMatcher(['خدمه عملاء', 'خدمه العملاء', 'كول سنتر', 'customer service', 'call center'])],
  ['tech', phraseMatcher(['برمجة', 'البرمجة', 'مبرمج', 'مبرمجة', 'تكنولوجيا المعلومات', 'it', 'software', 'programming'])],
  ['marketing', phraseMatcher(['التسويق', 'تسويق', 'ماركتنج', 'marketing'])],
  ['hr_admin', phraseMatcher(['hr', 'الموارد البشرية', 'إدارة', 'الإدارة', 'إداري', 'إدارية', 'admin'])],
  ['supply_chain', phraseMatcher(['سلاسل الإمداد', 'اللوجستيات', 'المشتريات', 'المخازن'])],
];

// Only explicit occupations, after the supported-role lookup. A typo or an unknown
// city is not evidence that Sanad can't serve the customer's field.
export const outsideCurrentFields = phraseMatcher([
  'سواقه', 'بارستا', 'كهربائي كنترول', 'كهربائي سيارات', 'مدير مطعم', 'فني انتاج ادوية', 'خدمة اجتماعية', 'سياحة وفنادق',
  'طبيب', 'طبيبة', 'دكتور اسنان', 'صيدلي', 'صيدلانية', 'صيدلة', 'تمريض', 'ممرض', 'ممرضة', 'علاج طبيعي',
  'مدرس', 'مدرسة لغة', 'معلم', 'تدريس', 'محامي', 'محامية', 'محاماة', 'محاماه', 'مستشار قانوني',
  'سائق', 'سواق', 'سائقين', 'نجار', 'سباك', 'لحام', 'نقاش', 'عامل نظافة', 'عامل انتاج', 'فرد امن',
  'حارس امن', 'امن بنات', 'امن وحراسه', 'اشراف امني', 'مشرف امن', 'مدير امن', 'نظافه', 'نظافة', 'عاملة نظافة', 'شيف', 'طباخ', 'ويتر', 'جرسون', 'باريستا', 'كوافير', 'حلاق', 'مترجم', 'صحفي',
  'doctor', 'dentist', 'pharmacist', 'nurse', 'lawyer', 'teacher', 'driver', 'chef', 'waiter', 'security guard',
]);

/** Recognise an opening self-description without routing ads or questions as candidates. */
export function startsWithJobDetails(input: string): boolean {
  if (/[?؟]|(?:^|\s)(?:مطلوب|مطلوبه|نبحث|نعلن|للعمل|للتقديم|hiring|wanted)(?=\s|$)/iu.test(normalizeText(input))) return false;
  const { field, place } = searchChoices(input);
  return !!(field || outsideCurrentFields(input)) && (!!place || /(?:^|\s)(?:انا|مجالي|خبرتي|شغال|شغاله|خبره)(?:\s|$)/u.test(normalizeText(input)));
}

export function searchChoices(input: string): Partial<JobSearch> {
  const text = stripContacts(input);
  const title = normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/(^| )ال(?=مبيعات|محاسب|تسويق|مشتريات|مخازن|مهندس)/gu, '$1')
    .replace(/(^| )مهندسه /gu, '$1مهندس ').replace(/(^| )(مدني|معماري)ه(?= |$)/gu, '$1$2');
  // Fallback only: «السكرتاريه» / «إدخال البيانات» name a role with the article on every word (campaign 2026-12-22).
  const bare = title.replace(/(^| )ال(?=\p{L}{3})/gu, '$1');
  const roleId = classifyRole(text) ?? classifyRole(title) ?? classifyRole(bare);
  const track = roleId ? SANAD_ROLES[roleId].track : fields.find(([, matches]) => matches(text))?.[0];
  const place = resolvePlace(normalizeText(text).replace(/(^| )قاهره(?= |$)/gu, '$1القاهره')
    .replace(/(^| )شبين الكوم(?= |$)/gu, '$1المنوفية').replace(/(^| )بلقاس(?= |$)/gu, '$1الدقهلية')
    .replace(/(^| )شبين القناطر(?= |$)/gu, '$1القليوبية')
    .replace(/(^| )اكتوبر$/u, '$1مدينة اكتوبر'));
  const choices: Partial<JobSearch> = {};
  if (track) choices.field = { track, roleId };
  if (!place.nonEgypt && !place.conflict && (place.governorate || place.metro)) {
    choices.place = { governorate: place.governorate, metro: place.metro };
  }
  return choices;
}

// In the directory the title is the only reliable positive remote-work signal.
const remoteTitle = phraseMatcher(['remote', 'work from home', 'wfh', 'عن بعد', 'من المنزل', 'من البيت']);
const notRemote = phraseMatcher(['not remote', 'non remote', 'no remote', 'hybrid', 'on site', 'onsite', 'ليس عن بعد']);
/** Broad replies like «محاسب» can also show related vacancies. Keep specific requests narrow. */
export function nearbyJobs(query: JobSearch, jobs: SanadMatchJob[], nowMs: number, holidays: ReadonlySet<string>): SanadMatchJob[] {
  const { field, place } = query;
  const broad = !field.roleId || ['acc_general', 'sales_rep', 'cs_agent', 'mkt_general'].includes(field.roleId);
  const exact = (job: SanadMatchJob) => Number(job.roleId === field.roleId);
  const local = (job: SanadMatchJob) => Number(!!place.governorate && job.place.governorate === place.governorate);
  // Same title guards as the CV preview (campaign 2026-12-21): no post sentence as a title, no foreign city in it.
  return jobs.filter(job => job.eligible && job.track === field.track && (broad || job.roleId === field.roleId)
    && (!query.remoteOnly || (remoteTitle(job.title) && !notRemote(job.title)))
    && !titleIsSentence(job.title) && !titleNamesAbroad(job.title)
    && placeMatches(place, { ...job.place, matched: [] })
    && !judgeFreshness(job.earliestMs, nowMs, holidays, job.validThroughMs).expired)
    .sort((a, b) => exact(b) - exact(a) || local(b) - local(a) || b.earliestMs! - a.earliestMs! || a.vacancyId.localeCompare(b.vacancyId));
}
