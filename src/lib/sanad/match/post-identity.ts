import { normalizeText } from '@/lib/funnel/arabic';
import { displayJobTitle, stripContacts } from '../jobs/roles';
import type { SanadMatchJob } from './types';

const plain = (text: string): string => normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The words of the title a customer reads. A copy from a channel ends with the link of the site it came from. */
const titleWords = (title: string): string => plain(displayJobTitle(stripContacts(title.replace(/https?:\/\/\S+/giu, ' '))))
  .replace(/^(?:مطلوب|مطلوبه|مطلوبين)(?: (?:فورا|حالا|للعمل|للتعيين))* (?=\S)/u, '');

const sameEmployer = (a: SanadMatchJob, b: SanadMatchJob): boolean =>
  (!!a.employer.id && a.employer.id === b.employer.id) || a.employer.nameKeys.some(key => b.employer.nameKeys.includes(key));

/** Titles are compared by the caller. */
function sameButTitle(a: SanadMatchJob, b: SanadMatchJob, words: number): boolean {
  const known = (job: SanadMatchJob) => !!(job.place.governorate || job.place.metro);
  const clash = (key: 'governorate' | 'metro') => !!a.place[key] && !!b.place[key] && a.place[key] !== b.place[key];
  if (clash('governorate') || clash('metro')) return false;
  if (sameEmployer(a, b)) return true;
  // «Telesales Agent» at two companies is two jobs.
  if (!a.employer.confidential && !b.employer.confidential) return false;
  // A title this long is the post's own sentence, copied from channel to channel. A short one («عامل نظافة») is the same line
  // to the customer only when nothing else in it differs.
  return words >= 4 || a.employer.confidential && b.employer.confidential && known(a) === known(b);
}

/** Do the two texts say the same thing? null when one of them has too little text to tell (a named employer's post keeps none). */
function sameText(a: SanadMatchJob, b: SanadMatchJob): boolean | null {
  const [x, y] = [a, b].map(job => new Set(plain(job.description ?? '').split(' ').filter(Boolean)));
  if (Math.min(x.size, y.size) < 8) return null;
  return [...x].filter(word => y.has(word)).length / Math.min(x.size, y.size) >= 0.6;
}

/** One advertisement stored more than once: a channel's copy, a site's copy, the same post again the next day.
 * `certain`: for a paid list, where two unnamed shops that both want a «مندوب مبيعات» are two chances. */
export function samePost(a: SanadMatchJob, b: SanadMatchJob, certain = false): boolean {
  if (a.vacancyId === b.vacancyId) return true;
  const title = titleWords(a.title), words = title.split(' ').length;
  if (!title || title !== titleWords(b.title) || !sameButTitle(a, b, words)) return false;
  if (!certain || sameEmployer(a, b)) return true;
  const text = sameText(a, b);
  return text ?? words >= 4;
}

/** Each advertisement once, in the order given. The copy that names its employer takes the place of one that does not. */
export function uniquePosts<T>(items: readonly T[], jobOf: (item: T) => SanadMatchJob): T[] {
  const kept: T[] = [], byTitle = new Map<string, number[]>();
  for (const item of items) {
    const job = jobOf(item), title = titleWords(job.title);
    const places = byTitle.get(title) ?? [];
    const at = title ? places.find(index => sameButTitle(jobOf(kept[index]), job, title.split(' ').length)) : undefined;
    if (at === undefined) { byTitle.set(title, [...places, kept.push(item) - 1]); continue; }
    if (jobOf(kept[at]).employer.confidential && !job.employer.confidential) kept[at] = item;
  }
  return kept;
}

export type PostGender = 'male' | 'female';
// normalizeText folds the hamza seats: «بائعة» is «بايعه», «مسئولة» is «مسيوله».
// «محاسبة», «خياطة», «مساعدة», «مدرسة» are also a field, a favour or a school: they say nothing about who may apply.
const FEMALE_TITLE = /(?:^| )(?:ال)?(?:عامله|عاملات|موظفه|موظفات|سكرتيره|سكرتيرات|بايعه|بياعه|بايعات|بياعات|مندوبه|مندوبات|كاشيره|مشرفه|مشرفات|مسووله|مسيوله|انسه|انسات|بنات|سيدات|سيده|فتاه|فتيات)(?= |$)/u;
const MALE_TITLE = /(?:^| )(?:ال)?(?:عامل|عمال|موظف|موظفين|موظفي|سكرتير|بايع|بياع|بايعين|بياعين|مندوب|مندوبين|مناديب|كاشير|مشرف|مشرفين|مسوول|مسيول|شباب|رجال|ذكور|ولد|اولاد|للجنسين|الجنسين)(?= |$)/u;
/** «عاملة نظافة», «مطلوب موظفة استقبال»: the title asks for a woman even where the text has no «للسيدات». */
export function titleGender(title: string): PostGender | null {
  const text = plain(displayJobTitle(title));
  return FEMALE_TITLE.test(text) && !MALE_TITLE.test(text) ? 'female' : null;
}
/** Who may apply, or null when the post does not say (or says both). */
export function postGender(job: Pick<SanadMatchJob, 'title' | 'requirements'>): PostGender | null {
  if (job.requirements?.conflicts.includes('gender')) return null;
  return job.requirements?.gender ?? titleGender(job.title);
}
