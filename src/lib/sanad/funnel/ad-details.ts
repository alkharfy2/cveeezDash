import { normalizeDigits } from '@/lib/funnel/arabic';
import { resolvePlace } from '../jobs/places';
import { containsContact, previewDisplayText } from './scrub';

/** Egyptian driving licences, from the one that drives least to the one that drives everything. */
export const LICENCES = ['private', 'third', 'second', 'first'] as const;
export type Licence = (typeof LICENCES)[number];

/** What an ad itself says, read by rules. A line we can't read is missing, never guessed: the customer is told «مش مكتوب في الإعلان». */
export interface JobAd {
  addressAr?: string;
  salaryAr?: string;
  /** The most the ad says it pays: «مرتب أعلى من 9000» leaves out what can't reach it. */
  salaryMax?: number;
  degreeAr?: string;
  ageAr?: string;
  ageMin?: number;
  ageMax?: number;
  hoursAr?: string;
  /** The lowest licence that is enough for this job. */
  licence?: Licence;
  /** «آخر ميعاد للتقديم»: only a date the source states. */
  deadlineMs?: number;
}

const ENTITIES: Readonly<Record<string, string>> = { nbsp: ' ', ndash: '-', mdash: '-', amp: '&', pound: '£', rsquo: "'", quot: '"' };
const plain = (text: string): string => normalizeDigits(text.replace(/&([a-z]+);/giu, (all, name: string) => ENTITIES[name.toLowerCase()] ?? all))
  .replace(/[\u064B-\u0652\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069]/gu, '').replace(/[\u2010-\u2015]/gu, '-').replace(/(\d)[,٬،](?=\d{3}(?!\d))/gu, '$1').replace(/٫\d+/gu, '');

const PAY = /(?:^|[^\p{L}])(?:ال)?(?:مرتب|راتب)(?![\p{L}])|\bsalary\b/iu;
const FOREIGN_PAY = /usd|aed|sar\b|kwd|qar\b|\$|€|euro|دولار|ريال|درهم|دينار|يورو/iu;
const NOT_PAY = /متوقع|expected|review|حاف[زي]|عمول|بدل|bonus|kpi/iu;
const FROM_TO = /(?:من\s*)?(\d{4,6})\s*(?:-|إلى|الى|الي|حتى|لحد|لـ|ل|\/|to)\s*(\d{4,6})(?!\d)/iu;
const money = (n: number): boolean => n >= 2000 && n <= 200_000;
function readPay(lines: readonly string[]): Pick<JobAd, 'salaryAr' | 'salaryMax'> {
  for (const line of lines) {
    // «مطلوب عامل إنتاج (7500 جنيه)»: the ministry prints the pay next to the job.
    const at = PAY.exec(line), beside = at ? null : /\(([^)]*\d{4,6}\s*جنيه[^)]*)\)/u.exec(line);
    if (!at && !beside) continue;
    if (FOREIGN_PAY.test(line)) continue;
    // «15,000 EGP base salary + 5,000 bonus»: in English the number can come first.
    const first = at && /(?<!\d)(\d{4,6})\s*(?:egp|جنيه)?\s*(?:(?:base|basic|net|gross|fixed)\s+)?$/iu.exec(line.slice(0, at.index + 1));
    if (first && money(+first[1])) return { salaryAr: `${+first[1]} جنيه`, salaryMax: +first[1] };
    const said = (at ? line.slice(at.index) : beside![1]).slice(0, 90), range = FROM_TO.exec(said), one = /(?<!\d)(\d{4,6})(?!\d)/u.exec(said);
    // What stands before the number decides: «المرتب 7000 جنيه + حافز» is a salary, «عمولة 7000» is not.
    const lead = said.slice(0, (range ?? one)?.index ?? 0);
    if (NOT_PAY.test(lead)) continue;
    if (range && money(+range[1]) && money(+range[2]) && +range[1] < +range[2] && +range[2] <= 5 * +range[1]) return { salaryAr: `من ${+range[1]} لـ${+range[2]} جنيه`, salaryMax: +range[2] };
    if (one && money(+one[1])) {
      const upTo = /(?:لحد|حتى|يصل|up to|حتي)\s*(?:إلى|الى|ل)?\s*$/iu.test(lead), from = /(?:يبدأ|يبدا|بيبدأ|بيبدا|ابتداء|من)[\s:]*$/u.test(lead);
      return { salaryAr: `${upTo ? 'لحد ' : from ? 'من أول ' : ''}${+one[1]} جنيه`, ...(from ? {} : { salaryMax: +one[1] }) };
    }
  }
  return {};
}

const AGE = /(?:^|[^\p{L}])(?:ال)?(?:سن|عمر)(?![\p{L}])|\bage\b/iu;
const age = (n: number): boolean => n >= 16 && n <= 70;
function readAge(lines: readonly string[]): Pick<JobAd, 'ageAr' | 'ageMin' | 'ageMax'> {
  for (const line of lines) {
    const at = AGE.exec(line);
    if (!at) continue;
    const said = line.slice(at.index, at.index + 60), before = line.slice(Math.max(0, at.index - 20), at.index);
    const range = /(\d{2})\s*(?:سن[هة]\s*)?(?:-|إلى|الى|الي|حتى|لحد|لـ|ل|to)\s*(\d{2})(?!\d)/iu.exec(said);
    if (range && age(+range[1]) && age(+range[2]) && +range[1] < +range[2]) return { ageAr: `من ${range[1]} لـ${range[2]} سنة`, ageMin: +range[1], ageMax: +range[2] };
    const one = /(?<!\d)(\d{2})(?!\d)/u.exec(said);
    if (!one || !age(+one[1])) continue;
    const lead = before + said.slice(0, one.index), after = said.slice(one.index + 2, one.index + 16);
    if (/حتى|حتي|لحد|لا\s*يزيد|لا\s*يتعدى|لا\s*يتعدي|يتعدي|يتعدى|أقصى|اقصى|max/iu.test(lead)) return { ageAr: `لحد ${one[1]} سنة`, ageMax: +one[1] };
    if (/لا\s*يقل|يبدأ|يبدا|أكبر|اكبر|min/iu.test(lead) || /^\s*(?:سن[هة]\s*)?(?:فأكثر|فاكثر|\+)/u.test(after)) return { ageAr: `من ${one[1]} سنة`, ageMin: +one[1] };
  }
  return {};
}

function readDegree(lines: readonly string[]): string | undefined {
  for (const line of lines) {
    if (/لا يشترط مؤهل|بدون مؤهل|مؤهل أو بدون|جميع المؤهلات|مؤهل متوسط - بدون/u.test(line)) return 'مش شرط';
    const at = /(?:^|\(|\s)(?:ال)?مؤهل(?:\s+(?:الدراسي|المطلوب))?\s*:?\s+([^|()،,]+)/u.exec(line);
    // «عال - متوسط حسب المهنة المطلوبة» covers several jobs on one page: which one asks for what is not said.
    if (!at || /حسب/u.test(at[1])) continue;
    const said = at[1].split(/\s*-?\s*(?:خبر|من الجنسين|يجيد|السن)/u)[0], low = /(?:لا يقل عن|على الأقل)/u.test(said), found: string[] = [];
    if (/عال[يى]?(?!\p{L})|جامعي|بكالوريوس|ليسانس/u.test(said)) found.push('عالي');
    if (/فوق ?(?:ال)?متوسط/u.test(said)) found.push('فوق المتوسط');
    if (/(?<!فوق ?(?:ال)?)متوسط|دبلوم/u.test(said)) found.push('متوسط');
    if (/[إا]عدادي/u.test(said)) found.push('إعدادية');
    if (/ابتدائي/u.test(said)) found.push('ابتدائية');
    if (/يقرأ|القراءة/u.test(said)) found.push('يقرا ويكتب');
    if (found.length) return found.join(' أو ') + (low ? ' على الأقل' : '');
  }
  return lines.some(line => /\bbachelor/iu.test(line)) ? 'بكالوريوس' : undefined;
}

/** «10 ص», «6 مساءً», «5:30 PM» → «10 الصبح», «6 المغرب». */
function clock(hour: string, minutes: string | undefined, half: string): string | null {
  const h = Number(hour);
  if (h < 1 || h > 12) return null;
  const pm = /^(?:م|مساء|pm|p|عصر|ظهر|ليل|المغرب|الضهر|الظهر|العصر|بالليل)/iu.test(half), time = `${h}${minutes && minutes !== '00' ? `:${minutes}` : ''}`;
  if (!pm) return h === 12 ? `${time} بالليل` : `${time} الصبح`;
  return `${time} ${h === 12 || h <= 2 ? 'الضهر' : h <= 5 ? 'العصر' : h === 6 ? 'المغرب' : 'بالليل'}`;
}
const HALF = '(ص|م|صباح\\S*|مساء\\S*|الصبح|الضهر|الظهر|العصر|المغرب|بالليل|am|pm|a\\.m|p\\.m)';
const SPAN = new RegExp(`(?<!\\d)(\\d{1,2})(?::(\\d{2}))?\\s*${HALF}(?!\\p{L})\\.?\\s*(?:-|إلى|الى|الي|حتى|حتي|لحد|لـ|ل|to)?\\s*(?:الساعة\\s*)?(\\d{1,2})(?::(\\d{2}))?\\s*${HALF}(?!\\p{L})`, 'iu');
function readHours(lines: readonly string[]): string | undefined {
  for (const line of lines) {
    // The hours of an interview are not the hours of the job.
    if (/مقابل|انترفيو|interview|تواصل|اتصال|استفسار|واتس|حضور|التقديم/iu.test(line)) continue;
    const span = SPAN.exec(line), from = span && clock(span[1], span[2], span[3]), to = span && clock(span[4], span[5], span[6]);
    if (from && to) return `من ${from} لـ${to}`;
    const many = /(?<!\d)(\d{1,2})\s*(?:ساعة|ساعه|ساعات)(?=\s*(?:عمل|يومي|في اليوم|شغل|$|\)|\+|-))|العمل\s+(\d{1,2})\s*ساعة|(\d{1,2})\s*(?:working )?hours (?:per day|daily|a day)|(\d{1,2}) working hours per day/iu.exec(line);
    const hours = Number(many?.slice(1).find(Boolean) ?? 0);
    if (hours >= 4 && hours <= 12) return `${hours} ${hours <= 10 ? 'ساعات' : 'ساعة'} في اليوم`;
  }
  return undefined;
}

/** «رخصة أولى أو ثانية» takes a second-class driver; «رخصة مهنية» takes any of the three professional classes. */
function readLicence(text: string): Licence | undefined {
  let lowest: Licence | undefined;
  for (const { index } of text.matchAll(/رخص/gu)) {
    const said = text.slice(index, index + 60).split(/\n|\.\s|\(?\s*العمل/u)[0];
    const named = LICENCES.filter(id => ({ private: /خاص/u, third: /ثالث|تالت|درجة 3/u, second: /ثاني|تاني|درجة 2/u, first: /[أا]ول/u })[id].test(said));
    const one = named[0] ?? (/مهني/u.test(said) ? 'third' : undefined);
    if (one && (!lowest || LICENCES.indexOf(one) < LICENCES.indexOf(lowest))) lowest = one;
  }
  return lowest;
}
export const licenceFits = (has: Licence, ad: Pick<JobAd, 'licence'>): boolean => !ad.licence || LICENCES.indexOf(has) >= LICENCES.indexOf(ad.licence);

/** What they studied: 0 nothing, 1 up to prep school, 2 a diploma or secondary school, 3 two years after it, 4 a university. */
export type Degree = 0 | 1 | 2 | 3 | 4;
const DEGREE_OF: Readonly<Record<string, Degree>> = { 'مش شرط': 0, 'يقرا ويكتب': 0, 'ابتدائية': 1, 'إعدادية': 1, 'متوسط': 2, 'فوق المتوسط': 3, 'عالي': 4, 'بكالوريوس': 4 };
/** «عالي أو متوسط» takes a diploma. */
const degreeNeeded = (ad: Pick<JobAd, 'degreeAr'>): Degree => Math.min(...(ad.degreeAr ?? 'مش شرط').replace(/ على الأقل$/u, '').split(' أو ').map(one => DEGREE_OF[one] ?? 0)) as Degree;
/** The ad's own age and degree against the customer's. Not in the ad = no reason to hide it, except for somebody under 18: only an ad that says it takes them. */
export function personFits(ad: Pick<JobAd, 'ageMin' | 'ageMax' | 'degreeAr'>, { age, degree }: { age?: number | null; degree?: Degree | null }): boolean {
  if (age != null && (ad.ageMin !== undefined && age < ad.ageMin || ad.ageMax !== undefined && age > ad.ageMax || age < 18 && ad.ageMin === undefined)) return false;
  return degree == null || degree >= degreeNeeded(ad);
}

/** The street and the town. An address that is only the company's office, next to a stated workplace, is left out. */
function readAddress(lines: readonly string[]): string | undefined {
  const stated = lines.find(line => /(?:مواقع|موقع|أماكن|اماكن|مكان|مقر) العمل\s*:?/u.test(line));
  const line = stated ?? lines.find(one => /^\W*(?:العنوان|المكان)\s*:/u.test(one));
  const said = line && (stated ? /(?:مواقع|موقع|أماكن|اماكن|مكان|مقر) العمل\s*:?\s*([^|)]+)/u : /(?:العنوان|المكان)\s*:\s*(.+)/u).exec(line)?.[1];
  if (!said || !/\p{Script=Arabic}{3}/u.test(said)) return undefined;
  const address = previewDisplayText(said.split(/المسمى|المؤهل|ويفضل|يفضل|متوفر|دوام/u)[0].replace(/\s*(?:-|\/|،)\s*/gu, '، ').replace(/[^\p{L}\p{N}،.:\s]+/gu, ' ').replace(/\s+/gu, ' ').trim().replace(/[،.\s:]+$/u, ''), 90);
  // «المكان: بشكل شخصي», «المكان: Remote»: a line under that word which names no place.
  const { governorate, metro } = resolvePlace(address);
  return address.length >= 4 && address.length < 90 && (governorate || metro || /(?:^|\s)(?:ش|شارع|طريق|(?:ال)?منطقة|مدينة|ميناء|كمبوند)\s/u.test(address)) ? address : undefined;
}

export function readJobAd(text: string | null, deadlineMs?: number | null): JobAd {
  const ad: JobAd = deadlineMs ? { deadlineMs } : {};
  if (!text) return ad;
  const said = plain(text), lines = said.split(/\n|•|\|(?=\s*\p{L})|(?<=\p{L}{2})\.\s/u).map(line => line.trim()).filter(Boolean);
  const degreeAr = readDegree(lines), hoursAr = readHours(lines), licence = readLicence(said), addressAr = readAddress(lines);
  const read: JobAd = { ...(addressAr ? { addressAr } : {}), ...readPay(lines), ...(degreeAr ? { degreeAr } : {}), ...readAge(lines), ...(hoursAr ? { hoursAr } : {}), ...(licence ? { licence } : {}), ...ad };
  return containsContact([read.addressAr, read.salaryAr, read.degreeAr, read.ageAr, read.hoursAr].filter(Boolean).join(' | ')) ? ad : read;
}
