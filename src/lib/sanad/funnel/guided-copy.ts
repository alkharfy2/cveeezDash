/**
 * Every word of the guided conversation (#171). The owner approved the wording on 2026-12-25; what changes with the customer is only
 * how they are addressed: masculine until their own words say they are a woman. No price, number or account is written here: they come from «باقات سند».
 */
import { mobilesIn, paymentAmountAr, PRIVACY_URL, refundAnswerAr, TALENT_LINK } from './copy';
import { normalizeLoose } from '@/lib/funnel/arabic';
import type { JobAd, Licence } from './ad-details';
import type { GuidedAsk, GuidedCv, GuidedJob, PastJob } from './guided-state';
import type { OfferTerms } from '../plans/config';
import type { PaymentMethod } from '../plans/types';

/** `f`: she said so herself. */
type F = boolean;
const w = (f: F, man: string, woman: string): string => f ? woman : man;
const write = (f: F): string => w(f, 'اكتب', 'اكتبي');
const option = (label: string, n: string, text: string): string => `*${label} : ${n}* ${text}`;
const paragraphs = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join('\n\n');

const ASKS: Record<'work' | 'years' | 'place', (f: F) => string> = {
  work: f => w(f, 'بتشتغل إيه؟', 'بتشتغلي إيه؟'),
  years: () => 'خبرتك كام سنة؟',
  place: f => w(f, 'ساكن في أنهي محافظة؟', 'ساكنة في أنهي محافظة؟'),
};
const EXAMPLE = 'مثال: خدمة عملاء، 3 سنين، القاهرة';
export type SearchAsk = keyof typeof ASKS;

export const helloAr = (morning: boolean): string => `${morning ? 'صباح' : 'مساء'} الخير 👋\nأنا سند، مساعد ذكاء اصطناعي من CVeeez. بدوّرلك على شغل في مصر، وهبعتلك دلوقتي لحد 3 وظايف مجانًا.`;
export const TWO_LEFT = 'فاضل سؤالين:';
/** What is still missing, in one message. All three have an example, one alone is a plain question. */
export function askAr(missing: readonly SearchAsk[], f: F): string {
  if (missing.length === 3) return `${write(f)}لي 3 حاجات في رسالة واحدة:\n${missing.map(id => `• ${ASKS[id](f)}`).join('\n')}\n\n${EXAMPLE}`;
  if (missing.length === 2) return `${TWO_LEFT}\n${missing.map(id => `• ${ASKS[id](f)}`).join('\n')}`;
  const [one] = missing;
  return one === 'years' ? `${ASKS.years(f)} لو من غير خبرة، ${write(f)} «من غير خبرة».`
    : one === 'work' ? `${ASKS.work(f)}\nمثال: خدمة عملاء، كاشير، سواق.` : ASKS.place(f);
}
/** Everything known so far, or the list it gave: while one of these still waits to be sent, the one made from the customer's next message replaces it. */
export const searchStep = (text: string): boolean => /^(?:فهمت: |تمام\. هدوّرلك بالبيانات دي:|دي أقرب |مفيش دلوقتي إعلان)/u.test(text);
export const understoodAr = (parts: readonly string[]): string => parts.length ? `فهمت: ${parts.join('، ')}.` : '';
export const askWorkAgainAr = (f: F): string => `معلش، مفهمتش الشغلانة. ${write(f)}ها بكلمة أو اتنين.\nمثال: خدمة عملاء، كاشير، سواق، محاسب.`;
export const askPlaceAgainAr = (f: F): string => `معلش، مفهمتش المكان. ${write(f)} اسم المحافظة بس.\nمثال: القاهرة، الجيزة، الشرقية.`;
export const askKindAr = 'هندسة إيه؟ مثال: مدني، كهربا، ميكانيكا.';
export const askLicenceAr = 'رخصتك خاصة ولا مهنية؟ ولو مهنية، درجة كام؟';
export const askOtherWorkAr = (f: F): string => `${w(f, 'تحب', 'تحبي')} أدوّرلك على شغل إيه؟\nمثال: كاشير، أمن، خدمة عملاء، سواق.`;
export const askOtherPlaceAr = (f: F): string => `${w(f, 'تحب', 'تحبي')} الشغل يكون في أنهي محافظة؟`;
export const askSalaryAr = (f: F): string => `${w(f, 'عايز', 'عايزة')} المرتب يبدأ من كام؟ مثال: 6000`;

/** Their work is not one Sanad searches (yet). */
export function closedAr(field: string | null, about: readonly string[], f: F): string {
  return [
    field ? understoodAr([field, ...about]) : understoodAr(about),
    `للأسف ${field ? `«${field}»` : 'المجال ده'} لسه مش عندي. ${w(f, 'تقدر تختار', 'تقدري تختاري')} واحدة من دول:`, '',
    option('الاختيار الأول', '1️⃣', w(f, 'تسجّل مجانًا في شبكة مواهب CVeeez، ولو ملفك عجب شركة تطلب تتواصل معاك', 'تسجّلي مجانًا في شبكة مواهب CVeeez، ولو ملفك عجب شركة تطلب تتواصل معاكي')),
    option('الاختيار التاني', '2️⃣', w(f, 'نعملك سيرة ذاتية (CV) احترافية، وتقدّم بيها بنفسك', 'نعملك سيرة ذاتية (CV) احترافية، وتقدّمي بيها بنفسك')),
    option('الاختيار التالت', '3️⃣', 'نعملك حساب LinkedIn احترافي'),
    option('الاختيار الرابع', '4️⃣', 'أدوّرلك على شغل في مجال تاني، زي النظافة أو الكاشير أو الاستقبال'), '',
    `${write(f)} رقم الاختيار.`,
  ].filter((line, i) => line || i > 1).join('\n');
}
export const closedPromptAr = (f: F): string => `${write(f)} رقم الاختيار من 1 لـ4.`;
export const talentAr = (f: F): string => `${w(f, 'سجّل', 'سجّلي')} من هنا، والتسجيل مجاني:\n${TALENT_LINK}\n\n${w(f, 'ولو تحب', 'ولو تحبي')} أدوّرلك على شغل في مجال تاني، ${write(f)} اسمه.`;
export const orderAr = (order: 'cv' | 'linkedin'): string => `تمام، طلبك ${order === 'cv' ? 'سيرة ذاتية (CV)' : 'حساب LinkedIn'}. بعتّ طلبك للفريق، وهيكلمك هنا بالسعر والتفاصيل.`;

const LICENCE_AR: Record<Licence, string> = { private: 'خاصة', third: 'مهنية درجة تالتة', second: 'مهنية درجة تانية', first: 'مهنية درجة أولى' };
export const confirmAr = (work: string, place: string, years: string | null, licence: Licence | null, f: F): string =>
  ['تمام. هدوّرلك بالبيانات دي:', `الشغل: ${work}`, `المكان: ${place}`, ...(years ? [`الخبرة: ${years}`] : []), ...(licence ? [`الرخصة: ${LICENCE_AR[licence]}`] : []), '', confirmPromptAr(f)].join('\n');
export const confirmPromptAr = (f: F): string => `لو صح، ${write(f)} 1. لو فيها غلط، ${write(f)} الصح.`;
export const whatIsWrongAr = (f: F): string => `إيه اللي غلط؟ ${write(f)} الشغل أو المكان أو الخبرة الصح.`;

const ORDINALS = [['الوظيفة الأولى', '1️⃣'], ['الوظيفة التانية', '2️⃣'], ['الوظيفة التالتة', '3️⃣']] as const;
const bare = (text: string): string => text.replace(/[*_~`]/gu, '').replace(/\s+/gu, ' ').trim();
/** «مطلوب كاشير في شركة النيل، شركة النيل»: the hiring word goes, and a company the title already names is not said twice. */
export function jobNameAr(job: Pick<GuidedJob, 'titleAr' | 'employerAr'>): string {
  const title = bare(job.titleAr).replace(/^مطلوب(?:ين)?\s+(?:فور[اًا]+\s+)?(?!ل)(?=\S)/u, ''), employer = job.employerAr && bare(job.employerAr);
  return !employer || normalizeLoose(title).includes(normalizeLoose(employer)) ? title : `${title}، ${employer}`;
}
const dayAr = (ms: number): string => new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'long' }).format(ms);
/** What the ad says, one line each. The salary is the only thing worth saying when the ad leaves it out. */
export function adLinesAr(job: GuidedJob): string[] {
  const { ad } = job, place = ad.addressAr && job.placeAr && !ad.addressAr.includes(job.placeAr) ? `${ad.addressAr}، ${job.placeAr}` : ad.addressAr ?? job.placeAr;
  return [
    place && `المكان: ${place}`, `المرتب: ${ad.salaryAr ?? 'مش مكتوب في الإعلان'}`, ad.hoursAr && `المواعيد: ${ad.hoursAr}`,
    ad.degreeAr && `المؤهل: ${ad.degreeAr}`, ad.ageAr && `السن: ${ad.ageAr}`, ad.deadlineMs && `آخر ميعاد للتقديم: ${dayAr(ad.deadlineMs)}`,
  ].filter((line): line is string => !!line);
}
export const jobBlockAr = (job: GuidedJob, i: number, one: boolean): string => [
  `*${one ? '' : `${ORDINALS[i][0]} : ${ORDINALS[i][1]} `}${jobNameAr(job)}*${job.onlyFor ? ` (${job.onlyFor === 'female' ? 'للسيدات بس' : 'للرجال بس'})` : ''}`, ...adLinesAr(job),
].join('\n');
const countAr = (n: number, f: F): string => n === 1 ? `دي أقرب وظيفة ${w(f, 'ليك', 'ليكي')}:` : `دي أقرب ${n === 2 ? 'وظيفتين' : `${n} وظايف`} ${w(f, 'ليك', 'ليكي')}:`;
export function jobsAr(jobs: readonly GuidedJob[], wanted: { work: string; where: string } | null, f: F): string {
  const nearest = jobs.length === 1 ? 'أقرب وظيفة' : jobs.length === 2 ? 'أقرب وظيفتين' : `أقرب ${jobs.length} وظايف`;
  return paragraphs(wanted ? `مفيش دلوقتي إعلان ${wanted.work} ${wanted.where}. ${nearest} ${w(f, 'ليك', 'ليكي')} في مكان تاني:` : countAr(jobs.length, f),
    ...jobs.map((job, i) => jobBlockAr(job, i, jobs.length === 1)), jobsPromptAr(jobs.length, !!wanted, f));
}
export const jobsPromptAr = (count: number, far: boolean, f: F): string => count === 1
  ? `لو مناسبة ${w(f, 'ليك', 'ليكي')}، ${write(f)} 1.\n${far ? `لو بعيدة، ${write(f)} «بعيد».` : `لو مش مناسبة، ${write(f)} «لا».`}`
  : `لو في وظيفة مناسبة ${w(f, 'ليك', 'ليكي')}، ${write(f)} رقمها.\nلو مفيش، ${write(f)} «ولا وظيفة».${far ? `\nلو بعيدة ${w(f, 'عليك', 'عليكي')}، ${write(f)} «بعيد».` : ''}`;
export const whichJobAr = (f: F): string => `أنهي وظيفة فيهم؟ ${write(f)} رقمها.`;

export const whyAr = (f: F): string => ['إيه اللي مش مناسب؟', option('الأول', '1️⃣', 'المكان'), option('التاني', '2️⃣', 'المرتب'), option('التالت', '3️⃣', 'نوع الشغل'), '', `${write(f)} الرقم، وهدوّرلك تاني مجانًا.`].join('\n');
export const notSearchedAr = (paid: boolean): string => `السكن والمواصلات ومواعيد الشغل بيكونوا حسب كل إعلان، ومش بقدر أختار الوظايف بيهم${paid ? '، لا قبل الاشتراك ولا بعده' : ''}.`;
export const whyPromptAr = (f: F): string => `${write(f)} 1 للمكان، أو 2 للمرتب، أو 3 لنوع الشغل.`;

export const searchDownAr = (f: F): string => `مش قادر أفتح الوظايف دلوقتي. ${write(f)} 1 كمان شوية وهدوّرلك.`;
export const ageAppliedAr = 'تمام، شلت الوظايف اللي السن فيها مش مناسب.';

/** Nothing fits, so nothing is sold. */
/** `where`: «في القاهرة», «من البيت». */
export const noneAr = (work: string, where: string | null, more: boolean, f: F): string => paragraphs(
  `مفيش دلوقتي ${more ? 'إعلانات تانية لـ' : 'إعلان '}${work}${where ? ` ${where}` : ''}، فمش هطلب من حضرتك اشتراك.`, nonePromptAr(f));
/** `watching`: they asked to be told already. */
export const nonePromptAr = (f: F, watching = false): string => `${watching ? 'لو' : `${w(f, 'لو تحب', 'لو تحبي')} أبلّغك أول ما ينزل إعلان مناسب، ${write(f)} «بلّغني».\nولو`} ${w(f, 'تحب', 'تحبي')} مجال تاني أو محافظة تانية، ${write(f)}هم وأدوّر فيهم.`;
export const watchingAr = 'تمام. هدوّر كل يوم لمدة أسبوعين، ولو نزل إعلان مناسب هبعتهولك هنا.';
export const foundLaterAr = 'لقيت اللي طلبت أبلّغك بيه 👇';

const guarantee = ({ trial }: OfferTerms): string | null => trial.guarantee && `لو وصلك أقل من ${trial.guarantee.jobs} وظايف، بنزوّدلك ${trial.guarantee.extensionAr} مجانًا.`;
/** The first time a price is said: after they chose a job. */
export function offerAr(job: GuidedJob, terms: OfferTerms, f: F): string {
  const { salaryAr } = job.ad, chosen = `اختيارك: ${jobNameAr(job)}${salaryAr ? /^\d/u.test(salaryAr) ? `، بـ${salaryAr}` : `، والمرتب ${salaryAr}` : ''}.`, sure = guarantee(terms);
  return paragraphs(chosen,
    [`عشان ${w(f, 'تقدّم', 'تقدّمي')} عليها، بعملك ملف في سند لمدة ${terms.trial.durationAr} بـ${terms.trial.priceEgp} جنيه. ${w(f, 'هتاخد', 'هتاخدي')} فيه:`,
      `• CV احترافي من مؤهلك وخبرتك، ${w(f, 'وتراجعه', 'وتراجعيه')} بنفسك`, '• وظايف جديدة توصلك هنا 5 أيام في الأسبوع',
      `• CV مخصوص لكل وظيفة ${w(f, 'تختارها', 'تختاريها')}، ومعاه طريقة التقديم`].join('\n'),
    [sure, `الـ${terms.trial.priceEgp} ${w(f, 'بتدفعها', 'بتدفعيها')} مرة واحدة لـCVeeez مقابل الـCV والبحث. قرار التعيين عند الشركة.`].filter(Boolean).join('\n'),
    offerPromptAr(f) + (terms.month ? `\n${w(f, 'عايز', 'عايزة')} مدة أطول؟ ${write(f)} «باقات».` : ''));
}
export const offerPromptAr = (f: F): string => `${w(f, 'عايز تبدأ', 'عايزة تبدئي')}؟ ${write(f)} «نبدأ».`;
export const priceAr = (terms: OfferTerms, f: F): string => [`${terms.trial.durationAr} بـ${terms.trial.priceEgp} جنيه${terms.month ? `، أو ${terms.month.durationAr} بـ${terms.month.priceEgp} جنيه` : ''}.`,
  `${w(f, 'بتدفع', 'بتدفعي')} مرة واحدة لـCVeeez، مقابل الـCV والبحث وطريقة التقديم.`].join('\n');
export const stepsAr = (f: F): string => `آخد بياناتك، ${w(f, 'وتدفع، وتراجع', 'وتدفعي، وتراجعي')} الـCV. بعدها أبعتلك طريقة التقديم، ووظايف جديدة 5 أيام في الأسبوع.`;
/** Asked how to pay before there is a job to pay for. */
export const jobFirstAr = 'نختار الوظيفة الأول، وبعدها أبعتلك السعر وطريقة الدفع.';
export const plansAr = (terms: OfferTerms, f: F): string => [
  'عندي مدتين:', option('المدة الأولى', '1️⃣', `${terms.trial.durationAr} بـ${terms.trial.priceEgp} جنيه`),
  ...(terms.month ? [option('المدة التانية', '2️⃣', `${terms.month.durationAr} بـ${terms.month.priceEgp} جنيه`)] : []), '', 'الـCV والوظايف وطريقة التقديم موجودين في المدتين.', '', plansPromptAr(f)].join('\n');
export const plansPromptAr = (f: F): string => `${write(f)} رقم المدة.`;
export const chosenPlanAr = (terms: OfferTerms, plan: 'trial' | 'month'): string => { const one = plan === 'month' && terms.month ? terms.month : terms.trial; return `اختيارك: ${one.durationAr} بـ${one.priceEgp} جنيه.`; };

/** The consent and the way to give the data are one question: a number accepts and chooses. */
const noticeAr = (f: F): string => paragraphs('محتاج بياناتك عشان أكتب الـCV، وأبعت ملفك ورقمك لشركات بتوظّف.',
  `هقراها بالذكاء الاصطناعي، وبتتخزّن على سيرفرات خارجية، وبنمسحها لو ${w(f, 'طلبت', 'طلبتي')}. وملخص من غير اسمك ورقمك ممكن يظهر على موقعنا.\nتفاصيل الخصوصية: ${PRIVACY_URL}`);
/** The first wording named no company. A copy of it that is still on its way asks what it says, and nothing more. */
const FIRST_WORDING = 'محتاج بياناتك عشان أكتب الـCV. هقراها بالذكاء الاصطناعي، وبتتخزّن على سيرفرات خارجية، وبنمسحها لو ';
export function methodAr(hasFile: boolean, f: F): string {
  return paragraphs(noticeAr(f), [
    `لو ${w(f, 'موافق، اختار', 'موافقة، اختاري')} الطريقة:`, option('الطريقة الأولى', '1️⃣', 'أسألك سؤال سؤال'), option('الطريقة التانية', '2️⃣', 'أبعتلك كل الأسئلة مرة واحدة'),
    option('الطريقة التالتة', '3️⃣', hasFile ? `أقرا الـCV اللي ${w(f, 'بعتّه', 'بعتيه')}` : `${w(f, 'تبعتلي', 'تبعتيلي')} CV قديم`)].join('\n'));
}
/** Word for word: a changed word is another notice and needs its own version. */
export const guidedNotice = (text: string): 'consent-g2' | 'consent-g1' | null => text.includes(noticeAr(false)) || text.includes(noticeAr(true)) ? 'consent-g2'
  : text.includes(FIRST_WORDING) ? 'consent-g1' : null;
export const methodPromptAr = (f: F): string => `لو ${w(f, 'موافق', 'موافقة')}، ${write(f)} رقم الطريقة: 1 أو 2 أو 3.`;
export const refusedAr = (f: F): string => `تمام، مش هسجّل أي بيانات. لو ${w(f, 'غيّرت', 'غيّرتي')} رأيك، ${write(f)} «موافق».`;
export const refusedPromptAr = (f: F): string => `لو ${w(f, 'حابب', 'حابة')} نكمّل، ${write(f)} «موافق».`;
export const fileLaterAr = 'وصلني الملف. هقراه لما نوصل لخطوة الـCV وبعد موافقتك.';
export const fileNeedsYesAr = (f: F): string => `وصلني الملف. لو ${w(f, 'موافق', 'موافقة')} أقراه، ${write(f)} 3.`;
export const voiceLaterAr = (f: F): string => `مش بقدر أسمع التسجيلات دلوقتي. ${write(f)}هالي من فضلك.`;
export const noCvAr = 'مش مشكلة. الـCV بكتبه أنا من كلامك.';

const NUMBERS = ['الأول', 'التاني', 'التالت', 'الرابع', 'الخامس'];
export const MAIN_ASKS = ['name', 'age', 'home', 'education', 'job'] as const satisfies readonly GuidedAsk[];
/** `known`: main questions answered earlier in the chat, so the numbers have no hole in them. */
export function questionAr(ask: GuidedAsk, cv: GuidedCv, known: readonly GuidedAsk[], f: F): string {
  const main = MAIN_ASKS.filter(id => !known.includes(id)), at = main.findIndex(id => id === ask), lead = at >= 0 ? `السؤال ${NUMBERS[at]}: ` : '';
  switch (ask) {
    case 'name': return `${lead}اسمك الثلاثي إيه؟`;
    case 'age': return `${lead}سنّك كام؟`;
    case 'home': return `${lead}${w(f, 'ساكن', 'ساكنة')} فين؟ ${write(f)} المنطقة والمحافظة.`;
    case 'education': return `${lead}آخر شهادة معاك إيه، وسنة كام؟\nمثال: دبلوم تجارة، 2019.`.replace('معاك', w(f, 'معاك', 'معاكي'));
    case 'job': return `${lead}${w(f, 'اشتغلت أو اتدرّبت فين قبل كده، وكنت شغال إيه', 'اشتغلتي أو اتدرّبتي فين قبل كده، وكنتي شغالة إيه')}؟\nمثال: كاشير في سوبر ماركت.\nلو دي أول مرة، ${write(f)} «أول مرة».`;
    case 'lasted': return `${w(f, 'قعدت', 'قعدتي')} هناك قد إيه؟ مثال: شهرين، أو سنة ونص.`;
    case 'duties': return `${w(f, 'كنت بتعمل', 'كنتي بتعملي')} إيه هناك في اليوم العادي؟\nلو صعب ${w(f, 'تكتبه، اكتب', 'تكتبيه، اكتبي')} «اكتبه إنت».`;
    case 'check': return draftAr(cv.jobs.at(-1) ?? { work: '' }, cv.draft ?? [], f);
    case 'more': return `${w(f, 'اشتغلت', 'اشتغلتي')} في مكان تاني؟ ${write(f)} اسمه و${w(f, 'كنت شغال', 'كنتي شغالة')} إيه، أو ${write(f)} «لأ».`;
    case 'military': return `موقفك من التجنيد إيه؟ مثال: أديت الخدمة، إعفاء، مؤجل.${f ? '' : '\nلو إنتي بنت، اكتبي «بنت».'}`;
    case 'phone': return `السؤال الأخير: نكتب في الـCV رقم الواتساب ده، ولا رقم تاني؟\nلو ده، ${write(f)} 1. لو رقم تاني، ${write(f)}ه.`;
    default: return '';
  }
}
const draftAr = (job: PastJob, lines: readonly string[], f: F): string => paragraphs(`كتبتلك الوصف ده:\n*${[bare(job.work), job.lasted && bare(job.lasted)].filter(Boolean).join('، ')}*\n${lines.map(line => `• ${line}`).join('\n')}`,
  `لو كله حصل، ${write(f)} 1. لو في حاجة ${w(f, 'معملتهاش، اكتبها', 'معملتيهاش، اكتبيها')} وأشيلها.`);
export const againAr: Partial<Record<GuidedAsk, (f: F) => string>> = {
  name: f => `محتاج الاسم زي البطاقة. ${write(f)} اسمك واسم والدك وجدك.`,
  age: f => `${write(f)} سنّك بالأرقام. مثال: 27`,
  home: f => `${write(f)} المنطقة والمحافظة. مثال: شبرا، القاهرة.`,
  education: f => `${write(f)} آخر شهادة وسنتها. مثال: دبلوم تجارة، 2019. ولو لسه ${w(f, 'بتدرس، اكتب «طالب»', 'بتدرسي، اكتبي «طالبة»')}.`,
  job: f => `${write(f)} اسم المكان و${w(f, 'كنت شغال', 'كنتي شغالة')} إيه. مثال: كاشير في سوبر ماركت.\nلو دي أول مرة، ${write(f)} «أول مرة».`,
  more: f => `${write(f)} اسم المكان التاني و${w(f, 'كنت شغال', 'كنتي شغالة')} إيه. لو مفيش، ${write(f)} «لأ».`,
  lasted: f => `${write(f)} المدة بس. مثال: شهرين، أو سنة ونص.`,
  duties: f => `${write(f)} ${w(f, 'كنت بتعمل', 'كنتي بتعملي')} إيه في الشغل ده، أو ${write(f)} «اكتبه إنت».`,
  phone: f => `${write(f)} رقم الموبايل كامل، 11 رقم.`,
  check: f => `${write(f)} الجملة اللي ${w(f, 'معملتهاش', 'معملتيهاش')} زي ما هي مكتوبة فوق، أو ${write(f)} 1 لو كله حصل.`,
  military: f => `${write(f)} واحدة من دول: أديت الخدمة، إعفاء، مؤجل، لسه مطلبتش.`,
};
export const reviewLaterAr = (f: F): string => `هبعتلك الـCV كله ${w(f, 'تراجعه وتعدّل', 'تراجعيه وتعدّلي')} فيه قبل التقديم.`;
export const removedAr = 'تمام، شلتها.';
export const togetherAr = (military: boolean, f: F): string => [`${write(f)}لي الإجابات دي، في رسالة واحدة أو أكتر:`,
  ...['اسمك الثلاثي', 'سنّك', w(f, 'ساكن فين (المنطقة والمحافظة)', 'ساكنة فين (المنطقة والمحافظة)'), 'آخر شهادة وسنتها',
    w(f, 'كل مكان اشتغلت أو اتدرّبت فيه: اسمه، وكنت شغال إيه، وقعدت قد إيه، وكنت بتعمل إيه', 'كل مكان اشتغلتي أو اتدرّبتي فيه: اسمه، وكنتي شغالة إيه، وقعدتي قد إيه، وكنتي بتعملي إيه'),
    ...(military ? ['موقفك من التجنيد'] : []), 'رقم الموبايل اللي نكتبه في الـCV'].map((line, i) => `${i + 1}. ${line}`), '', togetherPromptAr(f)].join('\n');
export const togetherPromptAr = (f: F): string => `لما ${w(f, 'تخلّص، اكتب', 'تخلّصي، اكتبي')} «خلصت».`;
export const togetherGotAr = (f: F): string => `وصلني. لو في حاجة فاضلة ${write(f)}ها، ولو ${w(f, 'خلصت، اكتب', 'خلصتي، اكتبي')} «خلصت».`;
export const cvInsideAr = 'الـCV الاحترافي موجود ضمن الاشتراك.';
export const readyAr = (f: F): string => `تمام، بياناتك كملت ✅ بكتب الـCV دلوقتي، وهبعتهولك هنا ${w(f, 'تراجعه', 'تراجعيه')}.`;
export const oldCvAr = (f: F): string => `${w(f, 'ابعت', 'ابعتي')} ملف الـCV أو صورته هنا.`;
export const unreadCvAr = 'مقدرتش أقرا الملف ده، فهنكتب البيانات سوا في كام سؤال.';

const nameOnAccount = (method: PaymentMethod): string | null => /اسم\s*:?\s*([^\n]+)$/mu.exec(method.textAr)?.[1]?.trim() ?? null;
/** The amount, the way, the number and the name on it, a line each. Null when the account has another shape: then its own text goes out. */
export function payAr(terms: OfferTerms, plan: 'trial' | 'month', number: PaymentMethod, others: boolean, f: F): string | null {
  const mobiles = [...new Set(mobilesIn(number.textAr))], name = nameOnAccount(number);
  if (mobiles.length !== 1) return null;
  return paragraphs([`المبلغ: ${paymentAmountAr(terms, plan)}`, `الطريقة: ${number.labelAr}`, `الرقم: ${mobiles[0]}`, ...(name ? [`الاسم اللي هيظهرلك: ${name}`] : [])].join('\n'),
    `بعد التحويل، ${w(f, 'ابعت', 'ابعتي')} صورة الإيصال هنا.${others ? `\n${w(f, 'عايز', 'عايزة')} طريقة دفع تانية؟ ${write(f)} «طريقة تانية».` : ''}`);
}
export const dataDoneAr = 'بياناتك كملت ✅ فاضل الدفع.';

const FIRST_OF_TWO = /^(?:عبد|أبو|ابو|أم|ام)$/u;
/** «عبد الرحمن», «أبو بكر» are one name. */
export const firstNameAr = (name: string | undefined): string | null => { const [a, b] = (name ?? '').trim().split(/\s+/u); return !a ? null : FIRST_OF_TWO.test(a) && b ? `${a} ${b}` : a; };
export function activatedAr(name: string | undefined, job: GuidedJob | undefined, firstList: string, f: F): string {
  const first = firstNameAr(name);
  return [`وصل التحويل ✅ اشتراكك بدأ${first ? ` يا ${first}` : ''}.`, '', `• هبعتلك الـCV ${w(f, 'تراجعه', 'تراجعيه')}`,
    ...(job ? [`• بعد موافقتك عليه، أبعتلك طريقة التقديم على ${jobNameAr(job)}`] : []), ...(firstList ? [`• ${firstList}`] : [])].join('\n');
}
export const activatedNoDataAr = (name: string | undefined): string => `وصل التحويل ✅ اشتراكك بدأ${firstNameAr(name) ? ` يا ${firstNameAr(name)}` : ''}.\nفاضل بياناتك عشان أكتب الـCV.`;
export function applyRouteAr(job: GuidedJob, route: { url: string | null; email: string | null } | null, f: F): string {
  return route ? [`طريقة التقديم على ${jobNameAr(job)}:`, route.url ?? `${w(f, 'ابعت', 'ابعتي')} الـCV على الإيميل ده: ${route.email}`].join('\n')
    : `الوظيفة اللي ${w(f, 'اخترتها', 'اخترتيها')} (${jobNameAr(job)}) إعلانها اتقفل. هبعتلك وظايف جديدة زيها في القوايم.`;
}

/** An answer read from the ads on their screen, never from a model. */
export type AdQuestion = 'salary' | 'age' | 'hours' | 'degree' | 'place' | 'deadline' | 'employer';
const AD_LABEL: Record<AdQuestion, (job: GuidedJob) => string | null> = {
  salary: ({ ad }) => ad.salaryAr ?? null, age: ({ ad }) => ad.ageAr ?? null, hours: ({ ad }) => ad.hoursAr ?? null, degree: ({ ad }) => ad.degreeAr ?? null,
  place: job => job.ad.addressAr ?? job.placeAr, deadline: ({ ad }) => ad.deadlineMs ? dayAr(ad.deadlineMs) : null, employer: job => job.employerAr,
};
const AD_NAME: Record<AdQuestion, string> = { salary: 'المرتب', age: 'السن', hours: 'المواعيد', degree: 'المؤهل', place: 'المكان', deadline: 'آخر ميعاد للتقديم', employer: 'الشركة' };
export const adAnswerAr = (kind: AdQuestion, jobs: readonly GuidedJob[]): string => jobs.length === 1
  ? `${AD_NAME[kind]} في ${jobNameAr(jobs[0])}: ${AD_LABEL[kind](jobs[0]) ?? 'مش مكتوب في الإعلان'}.${kind === 'place' && !jobs[0].ad.addressAr ? ' العنوان بالتفصيل عند الشركة نفسها.' : ''}`
  : `${AD_NAME[kind]} حسب الإعلانات:\n${jobs.map((job, i) => `${i + 1}. ${jobNameAr(job)}: ${AD_LABEL[kind](job) ?? 'مش مكتوب في الإعلان'}`).join('\n')}`;
export const howToApplyAr = (f: F): string => `التقديم بيكون من لينك أو رقم في الإعلان نفسه. ${w(f, 'اختار', 'اختاري')} الوظيفة، ومع الاشتراك أبعتلك طريقة التقديم وCV مخصوص ليها.`;
export const paysWhomAr = (terms: OfferTerms | null, f: F): string => `أيوه، ${w(f, 'إنت اللي بتدفع', 'إنتي اللي بتدفعي')} لـCVeeez${terms ? ` ${terms.trial.priceEgp} جنيه` : ''} مقابل الـCV والبحث. الشركة مش بتاخد منك فلوس، والوظايف اللي فوق مجانية.`;

/** What they ask before they agree to anything (`hear.asked`). Every line is one of the facts the sales model is given (`SALES_FACTS`), said shortly. */
export type Asked = 'source' | 'real' | 'why_pay' | 'pay_later' | 'in_parts' | 'refund' | 'few_jobs' | 'not_hired' | 'accepted' | 'who_applies' | 'benefits' | 'steps' | 'experience';
const SOURCE = 'دي إعلانات نزّلتها شركات على مواقع وقنوات التوظيف. بدوّر فيها 5 أيام في الأسبوع، وبستبعد أي إعلان بيطلب فلوس من المتقدّم.';
export function askedAr(kind: Asked, terms: OfferTerms | null, chosen: boolean, f: F): string | null {
  switch (kind) {
    case 'source': return SOURCE;
    case 'real': return `${SOURCE}\nبس مقدرش أأكد إن الشركة لسه مختارتش حد.`;
    case 'why_pay': return `${w(f, 'تقدر تدوّر وتقدّم لوحدك', 'تقدري تدوّري وتقدّمي لوحدك')} مجانًا.\nاللي ${w(f, 'بتدفعه', 'بتدفعيه')} لـCVeeez مقابل شغل بنعمله بدالك: CV من خبرتك، ووظايف جديدة 5 أيام في الأسبوع، وCV مخصوص لكل وظيفة ${w(f, 'تختارها', 'تختاريها')} ومعاه طريقة التقديم.`;
    case 'pay_later': return 'الاشتراك بيتدفع قبل ما نبدأ، لأنه مقابل الـCV والبحث، مش مقابل التعيين.';
    case 'in_parts': return terms && `المبلغ بيتدفع مرة واحدة. أقل مدة هي ${terms.trial.durationAr} بـ${terms.trial.priceEgp} جنيه.`;
    case 'refund': return refundAnswerAr(terms);
    case 'few_jobs': return terms && guarantee(terms);
    case 'not_hired': return `التعيين قرار الشركة، ومحدش يقدر يضمنه. الاشتراك مقابل الـCV والبحث، ولو وظيفة ماكملتش ${w(f, 'تختار', 'تختاري')} غيرها من الوظايف اللي بتوصلك.`;
    case 'accepted': return `لسه، دي إعلانات شغل. ${w(f, 'بتقدّم', 'بتقدّمي')} عليها بعد ما الـCV يجهز، والرد بييجي من الشركة نفسها.`;
    case 'who_applies': return `لو التقديم بالإيميل و${w(f, 'ربطت', 'ربطتي')} Gmail، بقدّم من إيميلك بعد موافقتك. لو من لينك أو رقم، ببعتلك الطريقة والـCV ${w(f, 'وتقدّم', 'وتقدّمي')} بنفسك.`;
    case 'benefits': return `عندي اللي مكتوب في الإعلان بس. اللي مش مكتوب ${w(f, 'اسأل', 'اسألي')} الشركة عنه وقت المقابلة.`;
    case 'steps': return chosen ? stepsAr(f) : `${w(f, 'تختار', 'تختاري')} وظيفة، و${stepsAr(f)}`;
    case 'experience': return 'عادي من غير خبرة، بختار وظايف تناسب مستواك. وشروط كل وظيفة بتحددها الشركة.';
  }
}
/** A question nobody here can answer: said plainly, with the way to a person. */
export const notSureAr = (f: F): string => `السؤال ده مش عندي إجابته. لو ${w(f, 'عايز', 'عايزة')} حد من الفريق يرد عليك، ${write(f)} «${w(f, 'عايز', 'عايزة')} أكلم موظف».`;
export const cvLaterAr = (chosen: boolean): string => `تمام، هنستخدمه. هطلبه منك بعد ${chosen ? 'موافقتك' : 'اختيار الوظيفة وموافقتك'}.`;
export const cvNotNeededYetAr = 'تمام. الـCV مش شرط عشان تشوف الوظايف.';

export const greetingReminderAr = (f: F): string => `لسه ${w(f, 'بتدوّر', 'بتدوّري')} على شغل؟ ${write(f)}لي شغلك ومحافظتك بس.\nمثال: كاشير، الجيزة`;

/** The answers both conversations share are written to a man; a woman in the guided one hears them as hers. Never a text the send gate compares (stop, erasure, payment lists). */
export const FOR_WOMAN: readonly (readonly [string, string])[] = [
  ['أهلاً بيك', 'أهلاً بيكي'], ['لما تحوّل، ابعت صورة الإيصال هنا', 'لما تحوّلي، ابعتي صورة الإيصال هنا'], ['ولو واقف معاك أي حاجة في الدفع، اكتبلي', 'ولو واقف معاكي أي حاجة في الدفع، اكتبيلي'],
  ['لو عايز تسألهم اكتب «عايز أكلم موظف»', 'لو عايزة تسأليهم اكتبي «عايزة أكلم موظف»'], ['مش مطلوب منك تدفع حاجة', 'مش مطلوب منك تدفعي حاجة'], ['وقت ما تحب نكمّل اكتبلي', 'وقت ما تحبي نكمّل اكتبيلي'],
  ['ممكن تكتبها بطريقة تانية', 'ممكن تكتبيها بطريقة تانية'], ['ولا مش مطمّن لسه، ولا الوظايف مش مناسبة ليك؟ اكتبلي', 'ولا مش مطمّنة لسه، ولا الوظايف مش مناسبة ليكي؟ اكتبيلي'],
  ['أنا معاك دلوقتي', 'أنا معاكي دلوقتي'], ['إنك عايز تكلّم حد', 'إنك عايزة تكلّمي حد'], ['مكمّل معاك هنا', 'مكمّل معاكي هنا'], ['وأنا معاك هنا', 'وأنا معاكي هنا'],
  ['حقك تسأل ', 'حقك تسألي '], ['مناسبة ليك قبل ما تدفع أي حاجة', 'مناسبة ليكي قبل ما تدفعي أي حاجة'], ['لو وافقت بنفسك', 'لو وافقتي بنفسك'], ['وتقدر توقف في أي وقت لو بعت «وقف»', 'وتقدري توقفي في أي وقت لو بعتي «وقف»'],
  ['ابعت صورة التحويل هنا عشان الفريق يراجع', 'ابعتي صورة التحويل هنا عشان الفريق يراجع'], ['اللي إنت عملته فعلًا. ابعت تفاصيل', 'اللي إنتي عملتيه فعلًا. ابعتي تفاصيل'],
  ['تختار المدة، وتدفع، وتبعت صورة', 'تختاري المدة، وتدفعي، وتبعتي صورة'], ['وتراجعه بنفسك', 'وتراجعيه بنفسك'],
  // After the payment: the CV, its corrections and Gmail.
  ['راجعه كويس: الأسماء', 'راجعيه كويس: الأسماء'], ['راجع آخر ملف CV وصلك، وابعت 1 لو تمام أو 2 لو عايز تعدّل', 'راجعي آخر ملف CV وصلك، وابعتي 1 لو تمام أو 2 لو عايزة تعدّلي'],
  ['مقدرتش أحدد التعديل. اكتب اسم الجزء', 'مقدرتش أحدد التعديل. اكتبي اسم الجزء'], ['وممكن تبعت تعديل واحد', 'وممكن تبعتي تعديل واحد'], ['عايز تغيّر إيه بالظبط', 'عايزة تغيّري إيه بالظبط'],
  ['أول ما توافق على الـ CV', 'أول ما توافقي على الـ CV'], ['ابعت 1️⃣ لو تمام أو 2️⃣ لو عايز تعدّل حاجة', 'ابعتي 1️⃣ لو تمام أو 2️⃣ لو عايزة تعدّلي حاجة'],
  ['يقدروا يكلموك، ابعتلي ', 'يقدروا يكلموكي، ابعتيلي '], ['اللي عايزهم في الـ CV', 'اللي عايزاهم في الـ CV'], ['ابعت «تخطي» لو مش عايز', 'ابعتي «تخطي» لو مش عايزة'],
  ['ابعته تاني في سطر واحد', 'ابعتيه تاني في سطر واحد'], ['أو ابعت «تخطي»', 'أو ابعتي «تخطي»'], ['فمش هينفع تشترك دلوقتي', 'فمش هينفع تشتركي دلوقتي'], ['أول ما تكمّلهم ابعتلي هنا', 'أول ما تكمّليهم ابعتيلي هنا'], ['تقدر تختار «عدّل» وتضيفه', 'تقدري تختاري «عدّل» وتضيفيه'],
  ['ابعت «اربط الإيميل» وهيوصلك', 'ابعتي «اربط الإيميل» وهيوصلك'], ['لو عايز تغيّر الإيميل ابعت «افصل', 'لو عايزة تغيّري الإيميل ابعتي «افصل'], ['لو محتاج حاجة ابعت «مساعدة»', 'لو محتاجة حاجة ابعتي «مساعدة»'],
];
export const forWomanAr = (text: string): string => FOR_WOMAN.reduce((all, [man, woman]) => all.replaceAll(man, woman), text);
