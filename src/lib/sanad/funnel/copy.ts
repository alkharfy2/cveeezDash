import { previewDisplayText, PREVIEW_DISPLAY_LIMITS as displayLimits } from './scrub';
import { FUNNEL_LIMITS, type Avoid, type HandoffReason, type JobSuggestion, type PreviewResult } from './types';
import { SANAD_TRACK_LABEL_AR } from '../tracks';
import type { AddGuideSection, EarlyQuestion } from './grammar';
import type { DutyChoice, UnappliedEdit } from '../cv/types';
import type { OfferTerms } from '../plans/config';
import type { PaymentMethod } from '../plans/types';
import type { DigestItem, DigestReply, Summary, SummaryKit, SummarySent } from '../daily/types';
import { DEFAULT_ALLOC_CONFIG, nextCairoYmd } from '../alloc/config';
import { DEFAULT_DAILY_CONFIG } from '../daily/config';
import { stripInvisibleMarks } from '@/lib/funnel/arabic';
import { businessWeekday, businessYmd, formatBusinessTime } from '@/lib/tz';

export const ROUTING_ASK = 'أساعدك في إيه؟\n1️⃣ بدوّر على شغل\n2️⃣ عايز أعمل CV';
export const ROUTING_QUESTION = `أهلاً بيك 👋 أنا سند من CVeeez. ${ROUTING_ASK}`;
export const ROUTING_REASK = 'ابعت 1 للبحث عن شغل، أو 2 لعمل CV.';
export const WRITE_PLEASE = 'ممكن تكتبلي ردّك هنا؟ 🙏';
export const HELLO = 'أهلاً بيك 👋 أنا سند من CVeeez.';
/** #176 and #177, the owner's words: in the first message to everybody whose messages a model reads and whose voice notes are heard. Every reply carries it until one of them has reached the customer (`noticePatch`). */
export const AI_NOTICE = 'بقرا رسايلك وبسمع الفويسات بالذكاء الاصطناعي عشان أفهمك وأرد عليك. التفاصيل: sanad.cveeez.net/privacy';
/** #178, the owner's words, to «مش عايز ذكاء اصطناعي». */
export const AI_OFF = 'تمام، مش هقرا رسايلك بالذكاء الاصطناعي تاني. كمّل معايا عادي 👍';
/** Until Dec 26, 2026. Whoever got this one was told nothing of voice notes. */
export const AI_NOTICE_TYPED = 'بقرا رسايلك بالذكاء الاصطناعي عشان أفهمك وأرد عليك. التفاصيل: sanad.cveeez.net/privacy';
/** The message as it is without that line. */
export const withoutAiNotice = (text: string): string => [AI_NOTICE, AI_NOTICE_TYPED].reduce((rest, line) => rest.endsWith(`\n\n${line}`) ? rest.slice(0, -line.length - 2) : rest.replace(`\n${line}\n`, ''), text);
export const isRoutingQuestion = (text: string): boolean => [ROUTING_QUESTION, `${HELLO}\n${ROUTING_ASK}`].includes(withoutAiNotice(text));
/** Campaign 2026-12-22: 289 customers, 109 reached a question they could answer. One digit answers this one. The order
 * is job-search.ts MENU_FIELDS. */
const NUMBERED_FIELDS = [
  '1️⃣ محاسبة', '2️⃣ مبيعات', '3️⃣ خدمة عملاء وكول سنتر', '4️⃣ سكرتارية وإدارة', '5️⃣ موارد بشرية HR',
  '6️⃣ تسويق وتصميم', '7️⃣ برمجة وIT', '8️⃣ هندسة', '9️⃣ مشتريات ومخازن',
];
/** #146: written by name, because ten digits and more no longer read as one key. «إنتاج» is there for the packing and factory work they ask about. */
const NAMED_FIELDS = [['security', 'أمن'], ['driving', 'سواقة وتوصيل'], ['hospitality', 'مطاعم وكاشير'], ['services', 'نظافة وبوفيه'], ['trades', 'فنيين وعمال إنتاج'], ['trades', 'خياطة'], ['trades', 'نسيج']] as const;
const orWrite = (avoid?: Avoid | null): string => {
  const names = NAMED_FIELDS.filter(([track]) => !avoid?.tracks?.includes(track)).map(([, name]) => name);
  return names.length ? `أو اكتب: ${names.join('، ')}` : '';
};
export const JOB_FIELDS_MENU = [...NUMBERED_FIELDS, orWrite()].join('\n');
/** Short and open on purpose. Campaign 2026-12-22, same ad: this question was answered within the hour by 87% (100 of 115), the numbered list
 * that replaced it by 68% (235 of 346; 60% in the same hours of the day). The list still comes second, when the answer needs it. */
export const ASK_JOB_SEARCH = 'ممكن أعرف مجال حضرتك وبتدوّر على شغل في أنهي مدينة؟ 😊\nهدوّرلك مجانًا على أقرب ٣ فرص متاحة في مصر.';
export const LOCAL_ONLY = 'سند بيغطّي الوظايف في مصر حاليًا. لو يناسبك شغل هنا، اكتبلي المدينة اللي بتفضّلها.';
export const FIRST_JOB = 'عادي تبدأ من غير خبرة 😊 اكتبلي مؤهلك ومدينتك وأي مهارة عندك، زي «خريج تجارة من طنطا وبعرف أستخدم Excel».';
/** The city is already known from the search. */
export const FIRST_JOB_SHORT = 'عادي تبدأ من غير خبرة 😊 اكتبلي مؤهلك وأي مهارة عندك، زي «خريج تجارة وبعرف أستخدم Excel».';
export const BEGINNER_OK = 'عادي تبدأ من غير خبرة 😊';
/** No money now, said while the model is down: nothing is sold again and nobody is promised a discount. */
export const NO_MONEY = 'متفهّم جدًا، مفيش أي مشكلة 🙏 الترشيحات اللي وصلتك مجانية ومش مطلوب منك حاجة. ووقت ما ظروفك تسمح اكتبلي هنا ونكمّل.';
export const PRICE_OBJECTION = 'متفهّم إن المبلغ مش مناسب دلوقتي 🙏 الترشيحات اللي وصلتك مجانية. هخلّي الفريق يراجع معاك إمكانية الخصم قبل أي دفع.';
export const CV_QUESTION = 'تقدر تكتب خبرتك هنا من غير CV. هنرشّحلك وظايف مجانًا، وتجهيز CV لكل وظيفة بتختارها ضمن الاشتراك الاختياري.';
export const SERVICE_BRIEF = 'سند بيساعدك تلاقي شغل في مصر حسب مجالك ومدينتك. أول ٣ ترشيحات حسب المتاح مجانًا، والمتابعة اليومية باشتراك اختياري.';
export const ASK_JOB_PLACE = 'بتدوّر على شغل في أنهي مدينة أو محافظة؟';
export const ASK_JOB_PLACE_HELP = 'اكتبلي اسم المحافظة أو المدينة بس، زي: القاهرة، الجيزة، الإسكندرية، المنصورة، طنطا.\nولو أي مكان في مصر يناسبك اكتب «أي مكان».';
export const ASK_JOB_FIELD = `بتدوّر على شغل في مجال إيه؟ ابعت الرقم:\n${JOB_FIELDS_MENU}\nمجال تاني أو أي شغل؟ اكتبه.`;
// Campaign 2026-12-22: an unclear answer gets different words, not the same question again.
export const ASK_JOB_FIELD_LIST = `مش متأكد إني فهمت المجال 🙏 ابعت رقم أقرب مجال ليك:\n${JOB_FIELDS_MENU}\nولو أي شغل يناسبك اكتب «أي شغل».`;
/** An engineer without a discipline: a civil engineer must not get mechanical posts. */
export const ENGINEERING_KINDS = 'مدني، معماري، كهرباء، ميكانيكا، اتصالات';
export const ASK_ENGINEERING = `هندسة إيه بالظبط (${ENGINEERING_KINDS})؟`;
/** Before the question repeated to a customer whose answer never left, or who was promised staff and heard nobody. */
export const LATE_REPLY = 'معلش اتأخرنا عليك 🙏';
/** A bare field/city question, with or without the greeting and the privacy line (gateway dispatch: never twice in a burst). */
export const isSearchPrompt = (text: string): boolean => {
  const bare = withoutAiNotice(text).replace(LATE_REPLY + '\n', '').replace(HELLO + '\n', '').replace(SEARCH_PRIVACY + '\n\n', '');
  return [ASK_JOB_SEARCH, ASK_JOB_FIELD, ASK_JOB_PLACE].includes(bare);
};
/** The longer second question. In a burst every message before it asks for the same list. */
export const isSearchHelp = (text: string): boolean => [JOB_SEARCH_HELP, ASK_JOB_FIELD_LIST, ASK_JOB_PLACE_HELP].includes(text.replace(LATE_REPLY + '\n', ''));
/** Fields Sanad does not search (#111): the talent network, then the fields Sanad does search. No staff handoff: 15 of
 * these waited for a human who had nothing to add. */
export const TRY_ANOTHER_FIELD = `ولو يناسبك شغل في مجال من دول، ابعت رقمه ومعاه مدينتك:\n${JOB_FIELDS_MENU}`;
export const OUTSIDE_AGAIN = `المجال ده مش متاح عند سند دلوقتي 🙏 لو يناسبك مجال من دول ابعت رقمه ومعاه مدينتك:\n${JOB_FIELDS_MENU}`;
/** The fields that take people without a degree in them. Numbers match JOB_FIELDS_MENU. */
const openFields = (avoid?: Avoid | null): string => [...([['sales', '2️⃣ مبيعات'], ['customer_service', '3️⃣ خدمة عملاء وكول سنتر'], ['hr_admin', '4️⃣ سكرتارية وإدارة'],
  ['supply_chain', '9️⃣ مشتريات ومخازن']] as const).filter(([track]) => !avoid?.tracks?.includes(track)).map(([, line]) => line), orWrite(avoid)].filter(Boolean).join('\n');
const OPEN_FIELDS = openFields();
const FIELD_NAMES = [...NUMBERED_FIELDS.map(line => line.replace(/^\S+ /u, '')), ...NAMED_FIELDS.map(([, name]) => name)].join('، ');
/** A field Sanad does not search, named at the offer: the free search answered it with jobs of the old field (tested 2026-12-23). No numbers: «1» and «2» are the two durations there. */
export const OUTSIDE_AT_OFFER = `المجال ده مش متاح عند سند دلوقتي 🙏\nالمتاح: ${FIELD_NAMES}.\nلو يناسبك حاجة منهم، اكتب اسمها ومعاها مدينتك وأدوّرلك مجانًا.`
  + '\nولو لأ، سجّل مجانًا في شبكة مواهب CVeeez: https://cveeez.net/talent';
/** Their CV is outside Sanad's fields (campaign 2026-12-22: these leads were handed to staff and lost). Numbers match JOB_FIELDS_MENU. */
export const PICK_FIELD = `مجالك الأساسي لسه مش عند سند 🙏 بس ممكن أدوّرلك في مجال من دول لو يناسبك، ابعت رقمه:\n${OPEN_FIELDS}`;
/** They turned this work down in their own words; it is said back once so they know it was heard. */
export function avoidedAr(avoid: Avoid): string {
  const names = [...(avoid.tracks ?? []).map(track => SANAD_TRACK_LABEL_AR[track]),
    ...(!avoid.tracks?.includes('sales') && avoid.roleIds?.includes('sales_rep') ? ['شغل المندوبين اللي في الشارع'] : []),
    ...(!avoid.tracks?.includes('sales') && avoid.roleIds?.includes('sales_coordinator') ? ['تنسيق المبيعات'] : []), ...(avoid.english ? ['وظايف عنوانها بيطلب إنجليزي'] : [])];
  return `تمام، مش هدوّرلك في ${names.join(' ولا ')} 👍`;
}
/** At the offer, under jobs from several fields: the daily lists need one of them. */
export const WHICH_FIELD = 'أنهي مجال أقرب ليك؟ اكتب اسمه وأدوّرلك فيه.';
/** Nothing of their fields is left after what they turned down. */
export const pickOtherFieldAr = (avoid: Avoid | null | undefined): string => 'تحب أدوّرلك في إيه؟ ابعت الرقم:\n'
  + openFields(avoid) + '\nولو مجال تاني اكتبه.';
export const PICK_FIELD_AGAIN = `ابعت رقم المجال اللي يناسبك وأدوّرلك فيه:\n${OPEN_FIELDS}`;
export const PICK_FIELD_PRO = `المجال ده محتاج مؤهل أو خبرة فيه. لو عندك، اكتبهالي في رسالة. ولو لأ، ابعت رقم مجال من دول:\n${OPEN_FIELDS}`;
// Campaign 2026-12-22: the list is in English because companies post it that way.
export const JOB_TITLES_AS_POSTED = 'أسماء الوظايف مكتوبة زي ما الشركات نزلتها 🙏 لما أراجع خبرتك، كل وظيفة هتوصلك ومعاها سبب مناسبتها ليك بالعربي.';
export const JOB_SEARCH_HELP = `ابعت رقم المجال واسم المحافظة في رسالة واحدة، زي «2 القاهرة» 🙏\n${JOB_FIELDS_MENU}\nولو أي شغل يناسبك اكتب «أي شغل» ومدينتك.`;
export const JOB_SEARCH_DONE = 'تمام، بالتوفيق لحضرتك 🙏';
/** Shown once, under the first question about field or city. */
/** Above the question, never under it: «لمسحه اكتب «امسح بياناتي»» as the last line was typed back as the next step, and four people a day erased
 * themselves (campaign 2026-12-23). */
export const SEARCH_PRIVACY = '🔒 كلامك بنستخدمه عشان ندوّرلك على شغل، وبيتخزّن على سيرفرات خارجية، وبنمسحه وقت ما تطلب.';
const CONSENT_CHOICES = '1️⃣ موافق   2️⃣ مش موافق';
/** consent-v5 (#166, owner: one consent for everything): companies and the site are named in the question itself, the page has the rest. */
export const PRIVACY_URL = 'https://sanad.cveeez.net/privacy';
const WHERE_IT_GOES = `سيرفرات خارجية، وملخص من غير اسمك ورقمك ممكن يظهر على موقعنا. تفاصيل الخصوصية: ${PRIVACY_URL}`;
export const EARLY_FILE_NOTICE = [
  'وصلني الملف ✅ موافق أحلّله بالذكاء الاصطناعي، وأبعتلك أنسب الوظايف ليك على واتساب مجانًا، وأبعت ملفك ورقمك لشركات بتوظّف؟',
  `مش هفتحه قبل موافقتك. بياناتك بتتحلّل وبتتخزّن على ${WHERE_IT_GOES}`,
  CONSENT_CHOICES,
].join('\n');
export const CONSENT_NOTICE = [
  'موافق إن سند يحلّل الـCV بالذكاء الاصطناعي، ويبعتلك وظايف على واتساب، ويبعت ملفك ورقمك لشركات بتوظّف؟',
  `بياناتك بتتحلّل وبتتخزّن على ${WHERE_IT_GOES}`,
  // The choices stay last, and no other word is quoted: «للتفاصيل اكتب «خصوصية»» read as an order. 59 of 331 who answered typed it, many right
  // after «موافق», and a quarter of them never wrote again (campaign 2026-12-23).
  CONSENT_CHOICES,
].join('\n');
/** Said right before CONSENT_NOTICE: what the yes gives. Campaign 2026-12-22: «ابعت كمّل» lost 83 of 109 at this step. */
export const NEXT_STEP_FREE = 'عايز ترشيحات على قد خبرتك؟ الخطوة الجاية مجانية: هتكتب خبرتك في رسالة أو تبعت CV، وأختارلك الأنسب ليك. ولو عجبتك، المتابعة كل يوم باشتراك اختياري.';
/** Sunday to Thursday. «كل يوم عمل» was also read as «a job every day». */
const WORK_DAYS = '5 أيام في الأسبوع';
/** The first list (owner, 2026-12-24): what Sanad is, what is free, and what is paid with its price, before anybody is asked for anything. The price used to
 * appear about 18 minutes and nine messages later, after «مجانًا» was all they had read. */
export const introAr = (offer: OfferTerms | null): string => offer ? [
  // Readers run from no schooling to a PhD (owner, Dec 24): one idea a line, everyday words, whose jobs these are, and who pays whom.
  'سند بيدوّرلك على الوظايف اللي الشركات معلنة عنها، وبيساعدك تقدّم عليها.',
  '',
  `• مجانًا: بعد ما توافق، تكتبلي خبرتك في رسالة أو تبعت الـCV لو عندك، وأختارلك لحد ${FUNNEL_LIMITS.previewItems} وظايف تناسبك.`,
  `• باشتراك، لو حبيت تكمّل: أدوّرلك ${WORK_DAYS} وأجهّزلك الـCV. أقل اشتراك ${offer.trial.durationAr}، وبتدفع ${offer.trial.priceEgp} جنيه.`,
].join('\n') : NEXT_STEP_FREE;
export const JOB_PICK = 'اختيار حلو 👌 قبل التقديم لازم أتأكد إن الوظيفة مناسبة لخبرتك.';
/** A voice note during the search: it is not opened before the consent (campaign 2026-12-22: three in a row got «اكتب»). */
export const VOICE_NEEDS_CONSENT = 'وصلني الفويس 🎙️ مش بقدر أسمعه قبل موافقتك. لو موافق، ابعت 1 وبعدها ابعت الفويس تاني.';
/** «ابعتلك الـCV؟» */
export const SEND_CV_HERE = 'آه، ابعت الـCV هنا PDF أو Word أو صورة 🙏';
/** «قريب من البيت» when the city is known already. */
export const CITY_LEVEL = 'البحث هنا على مستوى المحافظة أو المدن القريبة، مش الحي بالتحديد. ولو عايز مدينة تانية اكتبها.';
export const SAME_SEARCH = 'دي أقرب الفرص المتاحة دلوقتي لنفس المجال والمكان 🙏 تقدر تكتب مجال أو مدينة تانية.';
export const SEARCH_CONSENT_REFUSED = 'تمام، مش هحلّل بياناتك 👍 لو تحب أدوّر في مجال أو مدينة تانية اكتبها، ولو غيّرت رأيك اكتب «موافق».';
export const SEARCH_UNAVAILABLE = 'مش قادر أراجع الوظايف دلوقتي 🙏 ابعتلي «تاني» كمان شوية وهدوّرلك.';
export const ANOTHER_SEARCH = 'اكتبلي مدينة قريبة تانية، أو ابعت رقم مجال تاني:\n' + JOB_FIELDS_MENU;
export const REMOTE_NONE = 'مفيش دلوقتي فرص مكتوب بوضوح إنها من البيت 🙏';
export interface JobListKind { remoteOnly?: boolean; any?: boolean; afterPreview?: boolean }
export const ON_SITE_INSTEAD = 'لو يناسبك شغل من مقر الشركة، اكتبلي مدينتك وهدوّرلك فيها.';
export const ON_SITE_FIELD = 'لو يناسبك شغل من مقر الشركة، ابعت رقم مجالك ومعاه مدينتك:\n' + JOB_FIELDS_MENU;
/** «Storekeeper (أمين مخزن)»: most titles are posted in English and customers asked «ابعتها بالعربي». */
const bilingualTitle = ({ titleAr, roleAr }: Pick<JobSuggestion, 'titleAr' | 'roleAr'>): string => roleAr && !/[\u0621-\u064A]/u.test(titleAr) ? `${titleAr} (${roleAr})` : titleAr;
const onlyForAr = ({ onlyFor }: Pick<JobSuggestion, 'onlyFor'>): string => onlyFor ? onlyFor === 'female' ? ' (للسيدات بس)' : ' (للرجال بس)' : '';
/** The list only. Bullets, not numbers: after it «1» answers the consent question and nothing else. */
export function jobSuggestionsAr(items: JobSuggestion[] | null, { remoteOnly = false, any = false, afterPreview = false }: JobListKind = {}): string {
  if (!items) return SEARCH_UNAVAILABLE;
  const lines = items.slice(0, FUNNEL_LIMITS.previewItems).map(item => `▪️ ${[bilingualTitle(item), item.employerAr, item.placeAr].filter(Boolean).join(' — ')}${onlyForAr(item)}`);
  const body = !lines.length ? remoteOnly ? REMOTE_NONE : any ? 'ملقيتش وظايف مناسبة قريبة منك دلوقتي 🙏' : 'ملقيتش وظايف متاحة في مجالك قريبة منك دلوقتي 🙏'
    : [remoteOnly ? 'الفرص دي مكتوب في عنوانها إنها عن بُعد 👇'
      : items[0].farther ? 'مفيش فرص قريبة منك في المجال ده دلوقتي 🙏 دي أقرب فرص في محافظات تانية لو يناسبك الانتقال 👇'
      : items[0].elsewhere ? 'مفيش فرص قريبة منك في المجال ده دلوقتي 🙏 دي فرص في القاهرة والجيزة لو يناسبك الانتقال 👇'
      : any ? 'دي فرص قريبة منك ومتاحة من غير تخصص محدد 👇' : 'دي أقرب الفرص لمجالك ومكانك 👇', ...lines].join('\n');
  return afterPreview ? body + '\nالبحث هنا على مستوى المحافظة أو المدن القريبة، مش الحي بالتحديد.' : body;
}
/** Of five customers who typed «وقف», four had just read «لإيقافها اكتب «وقف»» here: the ways out are named, not quoted as the thing to write. */
const PRIVACY_REST = [
  '• بنحلّل الـCV بالذكاء الاصطناعي وبنخزّن البيانات على سيرفرات خارجية عند مقدّمي خدمة زي Google.',
  '• بنبعت وظايف وتحديثات على واتساب، وتقدر توقفها في أي وقت بكلمة وقف.',
  '• الموافقة دي مش اشتراك مدفوع. الدفع باختيارك.',
  '• لو ما اشتركتش، بنمسح بياناتك بعد ٩٠ يوم من آخر رسالة.',
  '• لو طلبت في أي وقت نمسح بياناتك، بنوقف استخدامها فورًا ونمسحها خلال ٣٠ يوم، والنسخ الاحتياطية خلال ٣٠ يوم كمان.',
];
/** For whoever agreed before consent-v5, or asked us not to share: nothing of theirs goes to a company they did not apply to. */
export const PRIVACY_DETAILS_JOBS_ONLY = ['سند بيستخدم بياناتك بس عشان يدوّرلك على شغل.', ...PRIVACY_REST].join('\n');
export const PRIVACY_DETAILS = [
  'سند بيستخدم بياناتك عشان يدوّرلك على شغل ويرشّحك لشركات بتوظّف.',
  '• الشركة اللي بتدوّر على حد زيك بنبعت لها اسمك ورقمك والـCV وخبرتك ومدينتك وموقفك من التجنيد والمرتب اللي طلبته. محادثتك مش بتتبعت.',
  '• على موقع cveeez.net ممكن يظهر ملخص من غير اسمك ورقمك: مجالك وخبرتك ومحافظتك ومهاراتك.',
  '• الترشيح مجاني ليك. الشركة هي اللي ممكن تدفع لنا.',
  '• لو مش عايز ملفك يروح لشركات، قولّي في أي وقت ونكمّل البحث عادي.',
  ...PRIVACY_REST,
  '• اللي اتبعت لشركة قبل ما تطلب المسح بيفضل عندها، وتقدر تسألنا اتبعت لمين.',
  `كل التفاصيل: ${PRIVACY_URL}`,
].join('\n');
/** «ماتبعتوش ملفي لشركات»: the sharing ends and everything else goes on. */
export const NO_SHARING = 'تمام ✅ ملفك مش هيتبعت لشركات من عندنا، وملخصك مش هيظهر على الموقع. البحث عن شغل ليك مكمّل عادي.';
export const CONSENT_DETAILS = PRIVACY_DETAILS + '\n\nموافق نكمّل؟\n' + CONSENT_CHOICES;
// Only used to recognize queued legacy notices without a reply index (consent-v2).
export const CONSENT_NOTICE_V1 = 'قبل ما نبدأ، محتاج موافقتك على الآتي:\n• سند هيحلل الـ CV بتاعك بالذكاء الاصطناعي عشان يدورلك على وظايف. بياناتك بتتحلل وبتتخزن عند مزودين خدمة برّه مصر (زي Google)، للغرض ده بس.\n• هنبعتلك على واتساب وظايف وتحديثات. توقفها في أي وقت لو بعت «وقف».\n• مفيش أي فلوس هتتدفع غير لو وافقت بنفسك على باقة مدفوعة.\n• لو مااشتركتش، بياناتك بتتمسح بعد 90 يوم من آخر رسالة.\n• لو كتبت «امسح بياناتي» في أي وقت، هنوقف استخدامها فوراً ونمسحها خلال 30 يوم (والنسخ الاحتياطية بتتمسح بعدها بـ 30 يوم كمان).\nموافق؟ ابعت «موافق» أو 1. مش موافق؟ ابعت 2';
export const CONSENT_REASK = 'ابعت 1 لو موافق أو 2 لو مش موافق.';
/** «ممكن تفاصيل اكتر» under a job list asks about the jobs, not about privacy. */
export const LIST_DETAILS = 'دي وظايف نزلتها الشركات فعلاً 🙏 بعد ما أراجع خبرتك مجانًا، ببعتلك الأنسب ليك ومعاه سبب مناسبته. تفاصيل التقديم بتكون مع الاشتراك.';
/** Years, degree or last job sent while the consent question is open. */
/** The offer's version: the list above is what there is (#170). */
export const SAME_AT_OFFER = SAME_SEARCH + '\nالبحث هنا على مستوى المحافظة أو المدن القريبة، مش الحي بالتحديد.';
export const DETAIL_NOTED = 'تمام، هاخد ده في الاعتبار ✅ فاضل موافقتك عشان أراجع خبرتك وأختارلك الأنسب.';
export const MASTER_APPROVAL_CLARIFY = 'راجع آخر ملف CV وصلك، وابعت 1 لو تمام أو 2 لو عايز تعدّل.';
export const MASTER_APPROVAL_WAITING = 'النسخة الجديدة في الطريق. راجع ملف الـ CV لما يوصلك وبعدين أكد الموافقة.';
export const DAILY_REPLY_RETRY = 'مش قادر أراجع ردك دلوقتي 🙏 ابعته تاني بعد شوية.';
/** A yes to a STOP/erasure question older than 24 h (audit Dec 21). */
export const CONTROL_EXPIRED = 'سؤالي عن الإيقاف/المسح كان من أكتر من يوم، فمش هنفّذ حاجة دلوقتي 🙏 لو لسه عايز كده اكتبلي طلبك تاني.';
export const CONTROL_REPLY_CLARIFY = 'محتاج أتأكد من قصدك 🙏 لو عايز توقف الرسايل ابعت «وقف»، ولو لأ نكمّل عادي.';
/** Stopped, and asking for the erasure in other words. */
export const ERASE_WHILE_STOPPED = 'الرسايل متوقفة زي ما طلبت. ولو عايز كل اللي بعته يتمسح، ابعت «امسح بياناتي» وهيتمسح على طول.';
export const CONSENT_FILE_WAITING = 'وصلني الملف ✅ هستنى موافقتك قبل ما أفتحه.\n1️⃣ موافق   2️⃣ مش موافق';
export const CONSENT_REFUSED = 'تمام، مش هحلّل بياناتك. لو غيّرت رأيك اكتب «موافق».';
export const ASK_CV = 'اكتبلي مجالك وخبرتك ومدينتك، مثلاً «محاسب من الجيزة، خبرة ٣ سنين وبعرف Excel».\nوممكن بدل الكتابة تبعت فويس لحد دقيقتين، أو CV بصيغة PDF أو Word لحد ٤ صفحات أو ٣ صور.';
/** After a search we already have the field and the city: ask only for what is missing. */
export const ASK_EXPERIENCE = 'تمام ✅ فاضل خطوة واحدة: اكتبلي اشتغلت إيه وكام سنة، وأهم حاجة بتعرف تعملها.\nأول مرة تشتغل؟ اكتب مؤهلك وأي مهارة عندك.\nوممكن تبعت فويس لحد دقيقتين، أو CV بصيغة PDF أو Word لحد ٤ صفحات أو ٣ صور.';
export const ASK_EXPERIENCE_REASK = 'مستني خبرتك في رسالة 🙏 مثلاً «٣ سنين كاشير وبعرف Excel» أو «خريج تجارة ٢٠٢٤ ومن غير خبرة».';
export const ASK_CV_REASK = 'ابعت الـCV أو اكتب خبرتك في رسالة واحدة، مثلاً 👇\n«محاسب في الجيزة، خبرة ٣ سنين في التكاليف وبستخدم Excel».';
export const PHOTO_ACK = 'وصلت الصورة ✅ ابعت باقي الصفحات، أو ابعت 1 لو خلصت.';
export const COLLECT_HINT = 'لو دي كل الصفحات ابعت 1. لو فيه باقي ابعته دلوقتي.';
export const PDF_TOO_BIG = 'حجم الملف أكبر من ٥ ميجا. ابعت نسخة أصغر أو لحد ٣ صور.';
export const PDF_TOO_MANY_PAGES = 'ممكن تبعت أهم ٤ صفحات في ملف PDF، أو لحد ٣ صور؟';
export const FILE_UNREADABLE = 'الملف مش بيفتح عندي. ممكن تبعته تاني PDF أو Word أو صور واضحة؟';
export const FILE_UNSUPPORTED = 'ممكن تبعت الـCV بصيغة PDF أو Word ‏(docx) أو صور؟ أو اكتب خبرتك هنا.';
export const SYNTHETIC_FIXTURES_ONLY = 'في المحادثة الوهمية ابعت السيرة من الأزرار الجاهزة بس 🙏';
export const IMAGE_TOO_BIG = 'الصورة أكبر من ٥ ميجا. ممكن تبعتها بحجم أصغر؟';
/** «معنديش CV» after the free list or the yes (campaign 2026-12-23: it went to the CV team and the free matches stopped). Asking for a CV still goes there. */
export const NO_CV_NEEDED = 'مش لازم CV 👍 هتكتب خبرتك في رسالة عادية وأدوّرلك على أساسها. ولو عايزنا نكتبلك CV، اكتب «CV».';
export const NO_CV_WRITE = 'مش لازم CV 👍 اكتبلي اشتغلت إيه وكام سنة، وأهم حاجة بتعرف تعملها، وأدوّرلك على أساسها.\nأول مرة تشتغل؟ اكتب مؤهلك وأي مهارة عندك.\nولو عايزنا نكتبلك CV، اكتب «CV».';
/** A bare «CV» that answers no offer of ours (campaign 2026-12-22/23: they meant the CV they were about to send, and were left waiting for the CV team). */
export const CV_WHICH = 'عندك CV جاهز؟ ابعته هنا PDF أو Word أو صور 👍\nولو عايزنا نكتبلك CV جديد، اكتب «CV».';
/** One line each, above the consent question. */
export const EARLY_ANSWERS: Record<EarlyQuestion, string> = {
  age: 'سند من سن 18 سنة، وبعدها كل شركة بتحدد شروطها بنفسها في الإعلان 👍',
  degree: 'كل إعلان وله شروطه 👍 فيه وظايف بتطلب مؤهل معيّن، وفيه وظايف بتهتم بالخبرة أكتر. اكتبلي مؤهلك وخبرتك وأدوّرلك على اللي يناسبهم.',
  contact: 'بيانات التقديم للشركة بتوصلك مع الاشتراك، والترشيحات الأولى مجانًا.',
  hours: 'المواعيد بتحددها الشركة نفسها، ومش كل الإعلانات بتكتبها.',
  salary: 'المرتب بتحدده الشركة نفسها حسب الخبرة، ومش كل الإعلانات بتكتبه.',
  place: 'المدينة مكتوبة جنب الوظيفة لو الإعلان ذاكرها، والعنوان بالتفصيل عند الشركة نفسها.',
  office: 'سند شغّال أونلاين هنا على واتساب، وهو تبع شركة CVeeez. بيانات التواصل على cveeez.net.',
  guarantee: 'بصراحة لأ: التعيين قرار الشركة ومحدش يقدر يضمنه. سند بيدوّرلك ويساعدك تقدّم صح.',
  licence: 'سند تبع CVeeez، شركة مصرية بتكتب الـCV وبتساعد الناس في التقديم على الشغل. بيانات الشركة والتواصل على cveeez.net.',
  others: 'أكيد 👍 اكتبلي مجال تاني أو مدينة تانية وأدوّرلك فيهم مجانًا.',
  no_pay: 'مش مطلوب منك تدفع حاجة دلوقتي 👍 الترشيحات الأولى مجانًا، والاشتراك بعدها اختياري.',
};
/** Someone who talks of dying. 16328 is the free, confidential, round-the-clock line of the General Secretariat of Mental Health (checked 2026-12-23). */
export const DISTRESS = 'كلامك مهم وواصلني 🤍 أنا برنامج، ومش هقدر أساعدك في ده زي إنسان.\nلو بتفكر تأذي نفسك، كلّم دلوقتي حد قريب منك، أو الخط الساخن للصحة النفسية 16328: مجاني وسرّي وشغّال 24 ساعة.\nوبلّغت زميل من الفريق يكلّمك هنا.';
/** «لا خلاص», «بلاش», «مش عايز أكمل» while we still ask them for something. */
export const LEFT = 'تمام، مفيش مشكلة 👍 بياناتك بتتمسح وقت ما تطلب.\nومش هكمّل غير لو حبيت، ووقتها اكتبلي هنا.';
export const FOUND_WORK = 'ألف مبروك 🎉 ربنا يوفّقك. لو احتجت سند في أي وقت اكتبلي هنا.';
export const HOME_OR_OFFICE = 'أغلب الإعلانات شغل من مقر الشركة، وفيه وظايف من البيت بس أقل 👍 لو عايز من البيت بس اكتب «من البيت».';
export const ASK_OTHER_FIELD = 'اكتبلي اسم المجال اللي بتدوّر فيه ومدينتك، ولو سند بيغطّيه أدوّرلك فورًا 🙏';
/** They chose a field and then said their work today is another one. */
export const workNowAr = (field: string): string => `شغلك الحالي مش من المجالات اللي سند بيدوّر فيها دلوقتي، بس أقدر أكمّل معاك في ${field} زي ما اخترت.`;
/** Under 18 nothing is sold (#185). */
export const TOO_YOUNG = 'الاشتراك عندنا من سن 18 سنة، فمش هينفع تشترك دلوقتي 🙏 أول ما تكمّلهم ابعتلي هنا وأدوّرلك على طول.';
/** «هسأل ابني وأرد عليكم» before the offer. */
export const LATER = 'على راحتك 👍 وقت ما تحب نكمّل اكتبلي هنا.';
export const REFUSED_HINT = 'لو حابب نكمل ابعت «موافق»';
// Campaign 2026-12-21: a customer whose audio we can't read sent it twice and got the same line twice. Point to text.
export const VOICE_FORMAT = 'التسجيل ده مش بيفتح عندي 🙏 ممكن تكتب خبرتك في رسالة؟ شغلك وسنين خبرتك ومدينتك.';
export const VOICE_TOO_LONG = 'ممكن تختصر التسجيل لدقيقتين أو تكتب خبرتك هنا؟';
export const VOICE_FAILED = 'الصوت مش واضح عندي. ممكن تكتبلي الكلام هنا؟';
export const NOT_CV = 'مش لاقي بيانات الشغل في الملف. ابعت الـCV أو اكتب خبرتك هنا.';
// Typed or spoken words are not a file: never «الملف» (campaign 2026-12-21).
export const NOT_CV_TEXT = 'مش لاقي في كلامك بيانات شغلك 🙏 اكتبلي شغلك وسنين خبرتك ومدينتك، أو ابعت الـCV.';
export const NO_TRACK = 'سند لسه مش بيغطّي مجالك، بس تقدر تسجّل مجانًا في شبكة مواهب CVeeez 👇';
export const TALENT_LINK = 'https://cveeez.net/talent';
export const TALENT_REQUESTS = 'لو شركة موثّقة مهتمة بملفك، هيوصلك طلب تواصل وإنت تختار توافق أو لأ.';
export const OPTIONAL_CV = 'تقدر تسجّل من غير CV. ولو حابب نجهّزلك واحد من خبرتك، اكتب «CV» لمعرفة تكلفة الخدمة.';
export const OPTIONAL_LINKEDIN = 'ولو حابب تظبط بروفايلك على LinkedIn، اكتب «لينكدإن» لمعرفة تكلفة الخدمة.';
export function talentReferralAr(offer?: 'cv' | 'linkedin'): string {
  const extra = offer === 'cv' ? OPTIONAL_CV : offer === 'linkedin' ? OPTIONAL_LINKEDIN : '';
  return [NO_TRACK, TALENT_LINK, TALENT_REQUESTS].join('\n') + (extra ? '\n\n' + extra : '');
}
export const pickFieldAr = (): string => `${PICK_FIELD}\n\nولو مش مناسبين، سجّل مجانًا في شبكة مواهب CVeeez:\n${TALENT_LINK}\nولو عايز CV احترافي من خبرتك، اكتب «CV».`;
/** While no model answers (sales-answer.ts, 'down'). */
export const ASK_A_PERSON = 'ولو سؤالك عن حاجة تانية، اكتب «عايز أكلم موظف» وهوصّل سؤالك للفريق.';
/** Sanad comes back by itself (outage-retry.ts): nobody has to guess when to send «1» again. */
export const CV_WAITING = 'وصلني اللي كتبته ✅ فيه ضغط على الخدمة دلوقتي، وأول ما أقراه هبعتلك النتيجة هنا. مش محتاج تبعته تاني 🙏';
export const FREE_BUSY = 'فيه ضغط دلوقتي 🙏 ابعت 1 بعد شوية عشان أجرّب تاني.';
export const ATTEMPTS_USED = 'الفحص المجاني متاح لملف واحد بس.';
export const CARD_REASK = 'البيانات صح؟ ابعت 1 للتأكيد أو 2 للتعديل.';
/** A correction after the last edit round is kept for the CV, and the search does not wait for it. */
export const EDIT_NOTED = 'كتبت ملاحظتك عندي ✅ وهتراجع الـCV بنفسك قبل أي تقديم.\nأدوّرلك دلوقتي؟ ابعت 1.';
/** The free card's corrections are used up: never a dead end (campaign 2026-12-22: two managers waited for staff here). */
export const EDITS_DONE = 'كده البيانات الأساسية تمام ✅ ولو لسه فيه حاجة عايز تظبطها، هتراجع الـCV بنفسك قبل أي تقديم.\nأدوّرلك دلوقتي؟ ابعت 1.';
export const EDIT_ASK = 'ابعتلي التصحيح في رسالة واحدة، زي «خبرتي ٦ سنين وساكن في الجيزة».';
export const EDIT_FAILED = 'ممكن تكتب المعلومة الصح مباشرة؟ زي «خبرتي ٦ سنين».';
export const PREVIEW_USED_BEFORE = 'استخدمت الفحص المجاني على الرقم ده قبل كده.';
export const PREVIEW_NONE = 'ملقيتش فرص مناسبة لخبرتك ضمن الوظايف المتاحة دلوقتي.';
/** They asked for work from home: say plainly which of the three are not. */
export const PREVIEW_NO_REMOTE = 'مفيش دلوقتي فرص من البيت في مجالك 🙏 دي فرص من مقر الشركة لو تناسبك.';
export const PREVIEW_FEW_REMOTE = 'شغل البيت المتاح دلوقتي قليل، فضفتلك معاه فرص من مقر الشركة.';
/** The reason line of a post that asks for English, for a customer whose profile has none (campaign 2026-12-23). */
export const PREVIEW_ASKS_ENGLISH = 'بتطلب إنجليزي';
export const PREVIEW_FOOTER = 'باقي تفاصيل التقديم متاحة بعد الاشتراك.';
export const PITCH_FIRST_SENTENCE = 'مع الاشتراك بدوّرلك كل يوم عمل، وبجهّز CV لكل وظيفة تختارها.';
export const SUBSCRIBE_PROMPT = 'لو حابب تعرف طريقة الدفع، ابعت «اشترك».';
export const PITCH = PITCH_FIRST_SENTENCE + '\nللسعر ابعت «بكام». تحب تشترك؟ ابعت «اشترك».';
export const SERVICE_EXPLAINED = PITCH_FIRST_SENTENCE + '\nبإذنك وبعد ربط Gmail بقدّم بالإيميل. لو التقديم على موقع، ببعتلك الملف واللينك عشان تقدّم بنفسك.';
export const HOW_IT_WORKS = SERVICE_EXPLAINED + '\n' + SUBSCRIBE_PROMPT;
/** «جرّب أسبوع بـ250 جنيه» — one line, wherever the price is only mentioned. */
export const trialLineAr = ({ trial }: OfferTerms): string => `جرّب ${trial.durationAr} بـ${trial.priceEgp} جنيه`;
const guaranteeAr = ({ trial }: OfferTerms): string | null => trial.guarantee
  && `لو وصلك فيه أقل من ${trial.guarantee.jobs} وظايف مناسبة، بنمدّه ${trial.guarantee.extensionAr} مجانًا`;
/** The two offers. Numbered only where «1» and «2» answer this message. */
export function optionsAr(offer: OfferTerms, numbered: boolean): string {
  const guarantee = guaranteeAr(offer), mark = (n: number) => numbered && offer.month ? `${n}️⃣ ` : '• ';
  return [`${mark(1)}${offer.trial.durationAr} تجربة: ${offer.trial.priceEgp} جنيه${guarantee ? ` (${guarantee})` : ''}`,
    offer.month && `${mark(2)}${offer.month.durationAr} كامل: ${offer.month.priceEgp} جنيه`].filter(Boolean).join('\n');
}
const startChoiceAr = (offer: OfferTerms): string => offer.month
  ? `ابعت 1 (${offer.trial.durationAr} تجربة) أو 2 (${offer.month.durationAr} كامل).` : 'ابعت «اشترك».';
/** The call to action under anything said at the offer. One digit is the easiest answer (campaign 2026-12-22). */
export const startPromptAr = (offer: OfferTerms | null): string => offer?.month
  ? `تحب تبدأ؟ ${startChoiceAr(offer)}` : START_PROMPT;
/** Campaign 2026-12-23: «هدفع 250 جنيه ولا هاخد 250 جنيه؟». «أسبوع تجربة: 250 جنيه» can be read as a paid trial week at work, so it says who pays. */
const PAID_FOR = 'إنت اللي بتدفع المبلغ ده لـCVeeez. بتدفعه مرة واحدة، والاشتراك مش بيتجدد لوحده.\nالمبلغ تمن البحث وتجهيز الـCV، مش تمن الوظيفة. والتعيين قرار الشركة صاحبة الوظيفة.';
/** #122: with a trial on sale the offer itself says the price. Campaign 2026-12-22: of 81 who saw one line with one price, 39 never wrote again and
 * most of the rest asked what the money is for, so the offer says what they get, for how much, and what the money does not buy. */
export const pitchAr = (offer: OfferTerms | null): string => offer ? [
  // Owner, 2026-12-24: «الاشتراك بيقدمله ايه بالظبط». In the order it happens, one step a line; «ترشيحات» can read as being nominated for the job.
  'لحد هنا كله كان مجانًا 👆',
  'لو عايزني أكمّل معاك باشتراك، هعملك الآتي:',
  '✅ أكتبلك CV احترافي من خبرتك، وتراجعه بنفسك',
  `✅ أدوّرلك ${WORK_DAYS}، من الأحد للخميس، وأبعتلك هنا الوظايف اللي تناسبك`,
  '✅ تختار الوظيفة اللي تعجبك، وأعدّل الـCV عشان يناسبها',
  // The ad they came from says «سند بيقدّملك» (Dec 2026): the offer says it too, with both ways it happens.
  '✅ أقدّملك من إيميلك بعد إذنك، أو أبعتلك طريقة التقديم وتقدّم بنفسك',
  '', offer.month ? 'الاشتراك نوعين:' : 'الاشتراك:', optionsAr(offer, true), '', PAID_FOR, '',
  offer.month ? 'تختار 1 ولا 2؟ ابعت الرقم بس. ولو عندك أي سؤال، اكتبه وهجاوبك.' : `${START_PROMPT} ولو عندك أي سؤال، اكتبه وهجاوبك.`,
].join('\n') : PITCH;
export const howItWorksAr = (offer: OfferTerms | null): string => offer ? [
  'الخطوات بسيطة 👇',
  '• تختار المدة، وتدفع، وتبعت صورة التحويل هنا. بنراجع التحويل واشتراكك يشتغل.',
  '• أجهّزلك CV احترافي من خبرتك، وتراجعه بنفسك.',
  '• كل يوم عمل أبعتلك وظايف مناسبة، وإنت تختار اللي يعجبك.',
  '• أظبط الـCV على كل وظيفة تختارها. بقدّم من إيميلك بإذنك، ولو التقديم على موقع ببعتلك الملف واللينك تقدّم بنفسك.',
  '', optionsAr(offer, true), startPromptAr(offer),
].join('\n') : HOW_IT_WORKS;
/** «تمام» under two offers says yes to neither: one short question before the payment details. */
export const CHOOSE_PLAN = 'تمام 👌 تبدأ بأنهي واحدة؟';
export const choosePlanAr = (offer: OfferTerms): string => `${CHOOSE_PLAN}\n${optionsAr(offer, true)}\nابعت 1 أو 2 وهبعتلك طريقة الدفع.`;
/** Under a reply at the offer that is not an answer (a greeting, «انت روبوت؟»). */
export const paywallMenuAr = (offer: OfferTerms | null): string => offer
  ? `لو عندك سؤال اكتبه وهجاوبك، ولو حابب تبدأ ${startChoiceAr(offer)}` : PAYWALL_MENU;
/** The model had no usable answer. */
export const WRITE_AGAIN = 'معلش، ممكن تكتبها بطريقة تانية؟ 🙏 ';
export const paywallUnclearAr = (offer: OfferTerms | null): string => offer
  ? `${WRITE_AGAIN}ولو حابب تبدأ ${startChoiceAr(offer)}` : PAYWALL_MENU;
/** A free search that found nothing sells nothing. */
export const SEARCH_ELSEWHERE = 'تحب أجرّب مدينة تانية أو مجال تاني؟ اكتبهم مع بعض، زي «مبيعات في القاهرة».';
/** Owner's own words, approved 2026-12-24, for the customers who wanted to start and nobody answered. The prices are written in it: send it only while they hold. */
export const OFFER_REMINDER = 'صباح الخير 🌷 معاك سند من CVeeez. لو لسه حابب نبدأ ندوّرلك على شغل، ابعت 1 لأسبوع تجربة بـ250 جنيه، أو 2 لشهر كامل بـ900 جنيه. ولو عندك أي سؤال اكتبه وهرد عليك.';
/** Every message a bare «1», «صح» or «تمام» answers at the offer. */
export const isOfferQuestion = (text: string): boolean => text === OFFER_REMINDER || /(?:تحب|حابب) (?:تبدأ|تشترك)؟? ابعت|تختار 1 ولا 2؟|ابعت 1 أو 2 وهبعتلك/u.test(text);
/** «1» answers the two-choice offer only. The older pitch («ابعت «اشترك»») on their screen is no proof they saw the choice. */
export const offerVersion = (text: string): 'choice' | 'word' => /(?:تختار 1 ولا 2؟|ابعت 1 )/u.test(text) ? 'choice' : 'word';
/** «بكام» from somebody who never subscribed: the two offers and what they include, not every plan in the list. */
export const offerPriceAr = (offer: OfferTerms, numbered: boolean): string => [
  'سعر الاشتراك في سند 👇', optionsAr(offer, numbered),
  'السعر شامل الـCV الاحترافي، والبحث كل يوم عمل، وتظبيط الـCV على كل وظيفة تختارها.', ...(numbered ? [startPromptAr(offer)] : []),
].join('\n');
/** Above the payment methods: what they chose, so nobody has to find their price in a list first. */
export function paymentHeadlineAr(offer: OfferTerms, plan: 'trial' | 'month' | null): string {
  const guarantee = guaranteeAr(offer);
  if (plan === 'month' && offer.month) return `تمام 👌 ${offer.month.durationAr} كامل بـ${offer.month.priceEgp} جنيه.`;
  if (plan === 'trial' || !offer.month) return `تمام 👌 ${offer.trial.durationAr} تجربة بـ${offer.trial.priceEgp} جنيه، وبيبدأ من أول قايمة وظايف توصلك.${guarantee ? `\n${guarantee}.` : ''}`;
  return `تمام 👌 حوّل مبلغ المدة اللي تناسبك:\n${optionsAr(offer, false)}`;
}
const WHICH_METHOD = '\n\nتحب تدفع بإيه؟\n';
const PICK_METHOD = 'ابعت الرقم وهبعتلك البيانات.';
const chosenAr = (offer: OfferTerms | null, plan: 'trial' | 'month' | null, priceAr: string): string => !offer ? priceAr
  : plan === 'month' && offer.month ? `تمام 👌 ${offer.month.durationAr} كامل بـ${offer.month.priceEgp} جنيه.`
  : plan === 'trial' || !offer.month ? `تمام 👌 ${offer.trial.durationAr} تجربة بـ${offer.trial.priceEgp} جنيه.`
  : `تمام 👌 المدة اللي تناسبك:\n${optionsAr(offer, false)}`;
/** #140 (campaign 2026-12-23): of 24 who got every account in one long message, 14 went silent. The owner's shorter version: how, then one account. */
export function paymentMenuAr(offer: OfferTerms | null, plan: 'trial' | 'month' | null, priceAr: string, methods: readonly PaymentMethod[]): string {
  return `${chosenAr(offer, plan, priceAr)}${WHICH_METHOD}${methods.map((method, i) => `${i + 1}️⃣ ${method.labelAr}`).join('\n')}\n\n${PICK_METHOD}`;
}
/** The numbered list without the price above it, or null when the text is not that list. */
export const paymentListOf = (text: string): string | null => text.endsWith(PICK_METHOD) && text.includes(WHICH_METHOD) ? text.slice(text.lastIndexOf(WHICH_METHOD)) : null;
/** For everything that is no choice yet, with the list on their screen. */
export const PICK_METHOD_AGAIN = 'ابعت رقم الطريقة اللي تناسبك من الرسالة اللي فوق، وهبعتلك البيانات على طول 🙏';
/** The sum they send. Nothing chosen yet: both, each with its duration. */
export const paymentAmountAr = (offer: OfferTerms | null, plan: 'trial' | 'month' | null): string => !offer ? 'مبلغ الاشتراك'
  : plan === 'month' && offer.month ? `${offer.month.priceEgp} جنيه`
  : plan === 'trial' || !offer.month ? `${offer.trial.priceEgp} جنيه`
  : `${offer.trial.priceEgp} جنيه (${offer.trial.durationAr}) أو ${offer.month.priceEgp} جنيه (${offer.month.durationAr})`;
/** One account, and what to do after paying. */
export const paymentDetailsAr = (method: PaymentMethod, amountAr: string): string =>
  `${method.textAr.split('{amount}').join(amountAr)}\n\nبعدها ابعت صورة ${method.id === 'card' ? 'تأكيد الدفع' : 'التحويل'} هنا، والفريق يراجعها ويفعّل اشتراكك.`;
export const mobilesIn = (text: string): string[] => text.match(/(?<!\d)01[0125]\d{8}(?!\d)/gu) ?? [];
const mobileOf = (method: PaymentMethod): string | null => {
  const found = new Set(mobilesIn(method.textAr));
  return found.size === 1 ? [...found][0] : null;
};
/** #145 (owner, 2026-12-24): Vodafone Cash and InstaPay go to one mobile number, so there is nothing to choose between them. Null while their numbers differ. */
export function sharedNumber(methods: readonly PaymentMethod[]): PaymentMethod | null {
  const cash = methods.find(one => one.id === 'vodafone_cash'), insta = methods.find(one => one.id === 'instapay');
  if (!cash || !insta || mobileOf(cash) === null || mobileOf(cash) !== mobileOf(insta) || !cash.textAr.includes(cash.labelAr)) return null;
  const labelAr = `${cash.labelAr} أو ${insta.labelAr}`;
  return { id: cash.id, labelAr, textAr: cash.textAr.replace(cash.labelAr, () => labelAr) };
}
/** What they chose and the number, in one message. The other ways stay one word away. */
export function paymentNumberAr(offer: OfferTerms | null, plan: 'trial' | 'month' | null, priceAr: string, number: PaymentMethod, methods: readonly PaymentMethod[]): string {
  const others = methods.filter(one => one.id !== 'vodafone_cash' && one.id !== 'instapay').map(one => one.labelAr);
  return [chosenAr(offer, plan, priceAr), paymentDetailsAr(number, paymentAmountAr(offer, plan)),
    ...(others.length ? [`ولو تحب تدفع بطريقة تانية (${others.join('، ')})، ابعت «طريقة تانية».`] : [])].join('\n\n');
}
/** They chose this one and still ask where to pay («الرقم لو سمحت» under an InstaPay address). `other` = what else they can ask for. */
export function accountAgainAr(method: PaymentMethod, amountAr: string, other: 'wallet' | 'any' | null): string {
  const address = /[^\s@]@[^\s@]/u.test(method.textAr);
  const opening = method.id === 'card' ? 'الدفع بالفيزا من اللينك ده، مفيش رقم بتحوّل عليه 👇' : address ? 'إنستاباي بيتحوّل فيه على العنوان ده، مش على رقم موبايل 👇' : mobileOf(method) ? 'ده الرقم اللي هتحوّل عليه 👇' : 'دي البيانات اللي هتحوّل عليها 👇';
  return [opening, paymentDetailsAr(method, amountAr), ...(address ? ['من تطبيق إنستاباي اختار التحويل لعنوان إنستاباي، واكتب العنوان زي ما هو فوق.'] : []),
    ...(other === 'wallet' ? ['ولو أسهل ليك تحوّل على رقم موبايل، ابعت «فودافون كاش».'] : other ? ['ولو تحب طريقة تانية، ابعت «طريقة تانية».'] : [])].join('\n\n');
}
/** What the model may say about the prices (sales-answer.ts). */
export const offerFactsAr = (offer: OfferTerms): string[] => [
  `أول اشتراك: ${offer.trial.durationAr} تجربة بـ${offer.trial.priceEgp} جنيه${offer.month ? `، أو ${offer.month.durationAr}${offer.month.durationAr === 'شهر' ? ' (30 يوم)' : ''} بـ${offer.month.priceEgp} جنيه` : ''}.`,
  `${offer.trial.durationAr} التجربة لأول مرة بس، وبيبدأ من أول قايمة وظايف توصل العميل، مش من يوم الدفع.`,
  ...(offer.trial.guarantee ? [`${guaranteeAr(offer)} (مرة واحدة).`] : []),
];
/** They thanked us or said no at the offer: one question about why, then a goodbye (campaign 2026-12-22: every «شكرا» ended the chat with no word on the reason). */
export const ASK_REASON = 'براحتك 🙏 بس يهمّني أعرف إيه اللي موقّفك: السعر، ولا مش مطمّن لسه، ولا الوظايف مش مناسبة ليك؟ اكتبلي وهجاوبك بصراحة.';
export const OFFER_GOODBYE = 'تمام، بالتوفيق لحضرتك 🙏 الترشيحات معاك، ولو احتجتني في أي وقت اكتبلي هنا.';
/** For the model, never for the customer (#172). */
export const SAID_NO_FACT = 'قال لأ على الاشتراك';
/** After the payment details. */
export const RECEIPT_PROMPT = 'لما تحوّل، ابعت صورة الإيصال هنا ونبدأ على طول 🙏 ولو واقف معاك أي حاجة في الدفع، اكتبلي.';
/** «2» or «فودافون كاش» under the payment methods: they picked how to pay (Dec 23: «2» was read as «لا»). */
export const METHOD_NOTED = 'تمام 👌 حوّل بالطريقة اللي اخترتها من الرسالة اللي فوق، وابعت صورة الإيصال هنا.';
/** Refunds are the team's decision; the model never words one. */
export const refundAnswerAr = (offer: OfferTerms | null): string => {
  const guarantee = offer && guaranteeAr(offer);
  return `سؤال في محله 🙏 الاشتراك مقابل البحث وتجهيز الـCV، مش مقابل التعيين.${guarantee ? ` في ${offer.trial.durationAr} التجربة، ${guarantee}.` : ''}\nأما استرجاع المبلغ فالفريق هو اللي يرد عليك فيه. لو عايز تسألهم اكتب «عايز أكلم موظف».`;
};
/** «بتضمنولي شغل؟»: said by the code, so the no is always plain and the trial's own promise is named exactly. */
export const hiringAnswerAr = (offer: OfferTerms | null): string => {
  const guarantee = offer && guaranteeAr(offer);
  return `بصراحة لا، مفيش ضمان للتعيين، ده قرار الشركة نفسها 🙏 اللي بتاخده من الاشتراك: بحث كل يوم عمل، وCV احترافي من خبرتك بيتظبط على كل وظيفة تختارها.${guarantee ? `\nوفي ${offer.trial.durationAr} التجربة، ${guarantee}.` : ''}`;
};
/** No free match fits their field and place (owner, 2026-12-24): the talent network, not the offer. The offer stays one word away. */
export const talentInsteadAr = (shown: boolean): string => [
  ...(shown ? ['دي أقرب وظايف لقيتها دلوقتي، بس ممكن تكون بعيدة عنك أو مختلفة عن مجالك 🙏', ''] : []),
  'قدّامك حاجتين، والاتنين مجانًا:', '',
  `• سجّل بياناتك في موقع CVeeez Talent. ${TALENT_REQUESTS}`, TALENT_LINK, '',
  '• اكتبلي مجال تاني أو مدينة تانية تناسبك، وأدوّرلك من جديد. زي «مبيعات في القاهرة».', '',
  shown ? 'ولو الوظايف اللي فوق تناسبك وعايزني أكمّل معاك، ابعت «إزاي».' : NO_MATCH_NEXT,
].join('\n');
export const NO_MATCH_NEXT = 'لو حابب تعرف إزاي بندوّر على فرص جديدة، ابعت «إزاي».';
export const FREE_EXPLAINED = 'الترشيحات الأولية وفحص الـCV لأول مرة مجانًا. المتابعة اليومية وتجهيز CV لكل وظيفة باشتراك اختياري.';
/** #122: «هدفع فلوس؟» hears the lowest real price too, so nobody meets it only at the end. */
export const freeExplainedAr = (offer: OfferTerms | null): string => offer ? `${FREE_EXPLAINED}\n${trialLineAr(offer)}.` : FREE_EXPLAINED;
/** What the model may say about Sanad (sales-answer.ts). Every line is a promise the code or the staff keep; prices are added from the owner's plans. */
export const BOT_ANSWER = 'أنا سند، برنامج بالذكاء الاصطناعي من CVeeez بيدوّر على شغل ويجهّز الـCV 🤖 ومعايا فريق حقيقي بيساعد لما يلزم.';
export const SALES_FACTS: readonly string[] = [
  SERVICE_EXPLAINED,
  FREE_EXPLAINED,
  'سند مساعد الوظايف من CVeeez، شركة مصرية بتكتب الـCV وبتساعد الناس في التقديم على الشغل.',
  'سند برنامج بالذكاء الاصطناعي مش إنسان، ووراه فريق من CVeeez بيراجع الدفع ويساعد لما يلزم.',
  'موقع الشركة cveeez.net، وفيه بيانات التواصل والشروط.',
  'سند مش صاحب الشغل ومش مكتب توظيف. الوظايف نزلتها شركات، والتعيين والمرتب والمواعيد قرار الشركة. مفيش ضمان للتعيين.',
  'أي حد بيطلب فلوس مقابل وظيفة أو تعيين مضمون يبقى نصب. سند مش بيبيع وظيفة: الفلوس مقابل شغل بيتعمل للعميل وبيشوفه بنفسه.',
  'سند بيدوّر كل يوم عمل، من الأحد للخميس، في أكتر من موقع وقناة توظيف، وبيستبعد الإعلانات اللي بتطلب فلوس من المتقدّم.',
  'العميل يقدر يدوّر لوحده مجانًا. الفرق إن سند بيعمل ده بداله كل يوم عمل، وبيظبط الـCV على كل وظيفة.',
  'الـCV بيتكتب من خبرة العميل الحقيقية بس، والعميل بيراجعه ويعدّله قبل ما يتبعت لأي شركة.',
  'العميل يقدر يكتب هنا مجال ومدينة تانيين، زي «شغل مبيعات في طنطا»، وسند يدوّرله فيهم مجانًا قبل ما يشترك.',
  `سند بيدوّر في المجالات دي بس: ${FIELD_NAMES}. أي مجال تاني، زي الطب والتمريض والتدريس والمحاماة، مش متاح عنده دلوقتي.`,
  'سند بيغطّي مصر بس، وأغلب الوظايف في القاهرة والجيزة، والشغل من البيت قليل.',
  'سند بيختار الوظايف بالمجال والمحافظة ومستوى الخبرة. السكن أو الإقامة والمواصلات والمرتب ومواعيد الشغل مش بيقدر يختار بيهم، لا قبل الاشتراك ولا بعده: بيكونوا حسب كل إعلان.',
  'الاشتراك بيتدفع قبل ما نبدأ، لأنه مقابل البحث وتجهيز الـCV مش مقابل التعيين. مفيش دفع بعد الشغل.',
  'مفيش سحب تلقائي من العميل: بيدفع مرة لكل مدة، وبعدها هو اللي يقرر يجدّد أو لأ.',
  'الترتيب: العميل بيكتب «اشترك»، وطريقة الدفع بتوصله هنا قبل ما يدفع. بعد ما يحوّل بيبعت صورة الإيصال، والفريق بيراجعها ويفعّل. بعدها بنجهّز الـCV وهو يراجعه، وبعد موافقته بتبدأ قوايم الوظايف كل يوم عمل.',
  'بعد الدفع سند بيكمّل البحث كل يوم عمل لحد آخر المدة اللي العميل دفعها، والقوايم بتوصله هنا ويشوفها بنفسه. ده شغلنا وبنلتزم بيه. الحاجة الوحيدة اللي مش في إيدينا هي قرار التعيين.',
  'تفاصيل التقديم على الترشيحات بتكون مع الاشتراك، إلا لو مكتوبة في الترشيح نفسه.',
  'عادي تبدأ من غير خبرة: سند بيدوّر على وظايف تناسب مستوى خبرتك.',
  'أسماء الوظايف مكتوبة بالإنجليزي زي ما الشركات نزلتها.',
  'العميل يقدر يطلب هنا مسح بياناته أو إيقاف الرسايل في أي وقت.',
];
export const PAYWALL_MENU = 'اكتب «بكام» للسعر، «إزاي» لشرح الخدمة، أو «اشترك» لطريقة الدفع.';
/** Under a model answer at the offer; the answer itself never carries the call to action. */
export const START_PROMPT = 'تحب تبدأ؟ ابعت «اشترك».';
export const PAYWALL_NOTED = 'تمام، وصلني ✅ لو عندك أي سؤال اكتبه هنا.';
/** «محدش رد عليا» before any payment; the step they are on follows. */
export const NOBODY_ANSWERED = 'معلش على التأخير 🙏 أنا معاك دلوقتي.';
/** A file at the offer from somebody who has no payment details yet: a CV or a job ad was announced as a transfer (campaign 2026-12-23). */
export const OFFER_FILE_ASK = 'الملف اللي بعته ما استخدمتوش 🙏 هو إيصال تحويل، ولا CV أو إعلان وظيفة؟';
export const OFFER_FILE_LATER = 'تمام 👍 مش محتاجه دلوقتي. بعد الاشتراك تقدر تبعتلي CV جديد أو إعلان وظيفة وأراجعه.';
export const PAYWALL_COURTESY = 'العفو، بالتوفيق لحضرتك 🙏';
export const HANDOFF_CV_ON_SHIFT = 'هحوّلك لزميلي في فريق الـCV يساعدك دلوقتي.';
export const HANDOFF_CV_OFF_SHIFT = 'هحوّلك لفريق الـCV، وهيردّوا عليك أول ما يكونوا متاحين.';
export const HANDOFF_SUB_ON_SHIFT = 'هحوّلك لزميلي يراجع معاك تفاصيل الاشتراك.';
export const HANDOFF_SUB_OFF_SHIFT = 'فريق الاشتراكات هيردّ عليك أول ما يكون متاح.';
/** Nobody takes the chat over: the owner is told and Sanad goes on, so no line here promises when somebody answers. */
export const STAYS_REASONS: readonly HandoffReason[] = ['human_request', 'price', 'payment', 'unclassified', 'extraction_failed', 'preview_failed', 'edit_rounds', 'paywall_media', 'subscribe'];
export function staysLineAr(reason: HandoffReason, again: boolean, trialPriceEgp: number | null): string {
  switch (reason) {
    case 'human_request': return again ? 'طلبك واصل للفريق 🙏 وأنا معاك هنا في أي سؤال.' : 'وصّلت للفريق إنك عايز تكلّم حد 🙏 أنا سند، مساعد آلي، ومكمّل معاك هنا لحد ما يردوا.';
    case 'price': return trialPriceEgp === null ? 'سؤال السعر وصّلته للفريق 🙏 وأنا معاك هنا.'
      : `متفهّم إن المبلغ مش مناسب دلوقتي 🙏 الترشيحات اللي وصلتك مجانية ومعاك، ووصّلت للفريق إنك محتاج سعر أقل.\nأقل حاجة نبدأ بيها أسبوع التجربة بـ${trialPriceEgp} جنيه. لو حبيت في أي وقت ابعت «اشترك».`;
    case 'payment': return 'وصّلت مشكلة الدفع للفريق 🙏 ولو تحب طريقة دفع تانية، اكتبلي «طريقة تانية».';
    case 'extraction_failed': case 'preview_failed': return 'حصلت مشكلة عندي وبلّغت الفريق بيها 🙏 ممكن نجرّب تاني.';
    case 'paywall_media': return 'المرفق وصل، وبلّغت الفريق بيه 🙏 وأنا معاك هنا.';
    case 'subscribe': return 'وصّلت للفريق إنك عايز تشترك 🙏 ونكمّل مع بعض هنا.';
    default: return 'رسالتك وصّلتها للفريق 🙏 وأنا مكمّل معاك هنا.';
  }
}
export const HANDOFF_GENERIC = 'هحوّلك لزميل من الفريق يساعدك 🙏';
/** A file sent while staff held the chat whose bytes were not kept (owner 2-أ). */
export const HELD_MEDIA_RESEND = 'معلش الملف اللي بعته وإنت مع الفريق موصلنيش، ابعته تاني لو سمحت 🙏';
/** Who Sanad is, for «انتو مين؟ ده نصب؟» (live test Dec 21). Every line is a promise the code keeps (consent notice, pitch, JOBS_HELP). */
export const TRUST_ANSWER = 'حقك تسأل 👍 أنا سند، مساعد الوظايف من CVeeez، شركة مصرية بتكتب الـ CV وبتساعد الناس في التقديم على الشغل. موقعنا cveeez.net\n'
  + '• المعاينة مجانية: بتشوف فيها وظايف حقيقية مناسبة ليك قبل ما تدفع أي حاجة.\n'
  + '• مفيش أي فلوس غير لو وافقت بنفسك على باقة مدفوعة، والدفع بيكون بس بالطرق اللي بنبعتها هنا.\n'
  + '• مفيش ضمان للتعيين، وتقدر توقف في أي وقت لو بعت «وقف».';
/** Owner 5-أ: one message on a provider outage; Sanad retries by itself (never «ابعت 1»). */
export const MASTER_PREPARING = 'بجهّز الـ CV بتاعك، هيوصلك خلال دقايق 🙏';
export const CV_READING = 'بقرأ الـ CV بتاعك دلوقتي، هرد عليك خلال دقايق 🙏';
/** A stray non-CV image/file after the CV was already accepted (live test Dec 21: a transfer screenshot). */
export const REPLACEMENT_REJECTED = 'الصورة دي مش باين إنها CV، فسيبت الـ CV اللي معايا زي ما هو ✅ لو عايز تغيّره ابعت الـ CV الجديد كامل.';
/** A malformed email in an email question (live test Dec 21: «name@example,com»). */
export const EMAIL_TYPO_HINT = 'الإيميل شكله فيه غلطة صغيرة (زي فصلة بدل النقطة أو مسافة). ابعته تاني كده: name@example.com، أو ابعت «تخطي».';
/** A residence correction in the middle of onboarding. */
export const residencyCorrectedAr = (place: string): string => `تمام، عدّلت السكن لـ ${place} ✅`;
export const ERASED = 'تمام ✅ وقفنا أي استخدام لبياناتك، وهتتمسح خلال 30 يوم.\nلو كنت ربطت جيميل، فصلناه دلوقتي. الإيميلات اللي اتبعتت قبل كده بتفضل في «المرسل» عندك في جيميل، ومنقدرش نمسحها من هناك.';
/** The way back is named: half of those who sent «وقف» had copied it from the privacy details (campaign 2026-12-23). */
export const STOPPED = 'تمام، مش هنبعتلك رسايل تاني من سند. لو حبيت ترجع في أي وقت، اكتب «كمّل».';
export const BACK_AFTER_STOP = 'ولا يهمك 🙏 رجعنا تاني.';
/** «كمّل» while the staff hold the chat (a receipt under review): the messages are back, the chat stays with them. */
export const BACK_WITH_STAFF = 'تمام، الرسايل رجعت تاني ✅ والفريق بيتابع معاك هنا.';
/** Once after a stop, when they write something else: they are not left in silence, and nothing starts again by itself. */
export const STOPPED_HINT = 'الرسايل متوقفة زي ما طلبت 🙏 لو عايز ترجع، اكتب «كمّل».';
/** «عايز اشترك» before the offer. */
export const SUBSCRIBE_FIRST = 'أهلًا بيك 👏 قبل ما تشترك بتأكد الأول إن فيه وظايف تناسبك، وده مجاني.';
export const CONFIRM_STOP = 'تحب نوقف رسايل سند خالص؟ ابعت 1 لو أيوه';
export const CONFIRM_ERASURE = 'تأكيد قبل المسح 🙏 كل اللي بعته هيتمسح، والبحث عن شغل ليك هيقف.\nابعت 1 للمسح، أو 2 نكمّل.';
/** Other words the second time: the same text within a minute is dropped as a repeat (gateway dispatch). */
export const CONFIRM_ERASURE_AGAIN = 'عشان أتأكد قبل ما أمسح كل اللي بعته وأوقف البحث:\nابعت 1 للمسح، أو 2 نكمّل.';
export const ACTIVATED = 'تم تفعيل اشتراكك في سند ✅ هسألك كام سؤال صغيرين عشان أدوّرلك صح.';
export const ACTIVATED_TRIAL = ACTIVATED + '\nوقت التجربة بيبدأ من أول قايمة وظايف توصلك، مش من دلوقتي.';
export const ONBOARDING_REASK_PREFIX = 'معلش مفهمتش 🙏 ';
// Review round 2, S2#15: more than 20 exclusions is refused, never cut; the question follows (resume point).
export const ONBOARDING_EXCLUDED_TOO_MANY = 'دي أكتر من 20 شركة 🙏 أقدر أحفظ لحد 20 بس، فابعت أهم 20 شركة مش عايزني أقدّم فيها عشان مفيش اسم يضيع.\n\n';
// Review round 2, S1#13: a file mid-questions is not used; say so, then repeat the question (the resume point).
export const ONBOARDING_FILE_NOT_USED = 'الملف ده مستخدمتوش 🙏 نخلّص الأسئلة الأول، وبعدها لو عايز تغيّر الـ CV ابعت «عدّل الـ CV» وبعدين ابعت الملف الجديد.\n\n';
/** S1#13: an active subscriber's PDF is neither a CV replacement nor a forward until the customer says which. */
export const ACTIVE_PDF_NOT_USED = 'الملف ده مستخدمتوش 🙏 لو ده CV جديد وعايزني أشتغل بيه بدل القديم، ابعت «عدّل الـ CV» وبعدين ابعت الملف تاني. ولو ده إعلان وظيفة، ابعته صورة أو انسخ كلامه هنا.';
export const Q_RESIDENCY = 'ساكن فين؟ اكتب المنطقة والمحافظة (مثلاً: مدينة نصر، القاهرة)';
export const Q_RESTRICT = 'تحب الوظايف تكون فين؟\n1️⃣ أي مكان في القاهرة الكبرى (القاهرة والجيزة)\n2️⃣ محافظتي بس';
export const Q_MILITARY = 'موقفك من التجنيد إيه؟\n1️⃣ أدّيت الخدمة\n2️⃣ معفي\n3️⃣ إعفاء مؤقت\n4️⃣ مؤجل\n5️⃣ مش منطبق عليّا';
export const Q_NOTICE = 'لو اتقبلت في شغل، تقدر تبدأ إمتى؟\n1️⃣ فوراً\n2️⃣ خلال أسبوعين\n3️⃣ خلال شهر\n4️⃣ أكتر من شهر';
export const Q_SALARY = 'أقل مرتب شهري تقبله كام جنيه؟ اكتب رقم، أو 0 لو مش فارقة';
export const Q_CURRENT_EMPLOYER = 'انت شغال دلوقتي؟ لو آه اكتب اسم الشركة، ولو لأ اكتب «لا»';
export const excludedSavedAr = (names: string[]): string => `تمام، مش هقدّم في: ${names.map(n => `«${n}»`).join('، ')} ✅`;
export const Q_EXCLUDED = 'فيه شركات مش عايزني أقدّم فيها؟ اكتب أساميها وافصل بينها بـ «،» أو اكتب «لا»\n(شركتك الحالية مش هقدّم فيها أصلاً)';
export const excludedQuestionAr = (employer?: string | null) => employer
  ? Q_EXCLUDED.replace('(شركتك الحالية مش هقدّم فيها أصلاً)', `(شركتك الحالية «${employer}» مش هقدّم فيها أصلاً)`) : Q_EXCLUDED;
export const Q_APPLY_CONSENT_V1 = 'آخر سؤال: موافق إن سند يقدّم باسمك من إيميلك على الوظايف اللي بالإيميل، ويبعتلك الملف واللينك للوظايف اللي على المواقع؟\n1️⃣ موافق\n2️⃣ مش موافق';
export const ONBOARDING_DONE = 'تمام، كده ملفك جاهز ✅ هبدأ أدوّرلك وأبعتلك الوظايف المناسبة.';
export const GMAIL_CONNECT_HINT = 'عشان أقدّم من إيميلك على الوظايف اللي بالإيميل، ابعت «اربط الإيميل» وهيوصلك لينك الربط.';
export const gmailConnectedAr = (email: string) =>
  `تم ربط Gmail ✅ (${email})\nمن دلوقتي طلبات التقديم اللي توافق عليها هتتبعت من الإيميل ده، وهتلاقيها عندك في «المرسل».\nلو مش انت اللي ربطته ابعت «افصل الإيميل».`;
export const ONBOARDING_DONE_NO_APPLY ='تمام ✅ مش هقدّم باسمك على أي وظيفة. هبعتلك الوظايف المناسبة والملفات وانت تقدّم بنفسك.';
export const BUSY_PAID = 'فيه ضغط على الخدمة دلوقتي 🙏 جرّب تاني بعد شوية وابعت 1';
export const PAID_NEED_CV = 'تمام ✅ فاضل حاجة واحدة: ابعتلي الـ CV بتاعك (ملف PDF أو Word أو صور، أو اكتبلي خبرتك في رسالة) عشان أبدأ أدوّرلك.';
export const PAID_REVIEW_CARD = 'تمام ✅ راجع بياناتك الأول:';
export const ACTIVE_ACK = 'تمام 👍 أنا شغال على الوظايف بتاعتك.';
export const ACTIVE_COURTESY = 'العفو 🙏 لو محتاج حاجة ابعت «مساعدة».';
export const CHAT_ACK = 'أهلاً بيك 🙏';
export const CHAT_COURTESY = 'تسلم 🙏';
export const GMAIL_BEFORE_APPLY = 'ربط Gmail بيكون بعد تفعيل الاشتراك والموافقة على التقديم من إيميلك.';
export const GMAIL_UNAVAILABLE = 'ربط Gmail مش متاح دلوقتي، جرّب تاني بعد شوية.';
export const GMAIL_ALREADY_CONNECTED = 'Gmail مربوط بالفعل ✅ لو عايز تغيّر الإيميل ابعت «افصل الإيميل» وبعدها «اربط الإيميل».';
export const COMPLAINT_ACK = 'حقك علينا 🙏 قولي تفاصيل المشكلة عشان نساعدك.';
export const JOBS_HELP = 'الفرص حسب خبرتك والمتاح، والمرتب حسب الإعلان. التعيين قرار الشركة.';
export const PAID_NEXT_STEPS = 'هنكمل أسئلة الاشتراك، وبعدها تراجع الـ CV وتوافق عليه. بعدها هبعتلك الوظايف المناسبة وتختار اللي أقدّم عليه.';
export const ACTIVE_HELP = 'لو محتاج تعرف اللي جاي ابعت «الخطوة الجاية». للموافقة على وظايف القائمة ابعت أرقامها زي «1 3». لو عايز تعدّل الـ CV ابعت «عدّل الـ CV». بياناتك بتتمسح وقت ما تطلب. للإيقاف ابعت «وقف»، ولفصل Gmail «افصل الإيميل».';
export const NEXT_STEPS = 'كده دورك تراجع قائمة الوظايف اللي هتوصلك في أيام العمل، من الأحد للخميس ما عدا الإجازات. ابعت أرقام الوظايف اللي موافق عليها زي «1 3»، أو «كله» للموافقة على القائمة، أو «لا» لو مش مناسبك حاجة. لو بترد على قائمة قديمة، استنى توضيح القائمة الحالية.\nالوظايف اللي بالإيميل: بعد موافقتك على التقديم وربط Gmail، التقديمات اللي توافق عليها بتتجهّز وتتراجع وبتتبعت من إيميلك خلال مواعيد العمل. الوظايف اللي على المواقع: بنبعتلك ملف CV مفصّل + لينك التقديم عشان تقدّم بنفسك.\nفي موعد الملخص اليومي هتعرف اللي اتبعت واللي لسه مستني، وتوصلك الملفات الجاهزة للوظايف اللي على المواقع. وفي آخر يوم عمل فيه متابعة أسبوعية.\nتقدر تبعتلي إعلان وظيفة لمراجعته. لو عايز تعدّل الـ CV ابعت «عدّل الـ CV». بياناتك بتتمسح وقت ما تطلب. للإيقاف ابعت «وقف»، ولفصل Gmail «افصل الإيميل».';
export const PAYMENT_SCREENSHOT = 'ابعت صورة التحويل هنا عشان الفريق يراجع الدفع ويفعّل اشتراكك.';
/** «ده الإيصال» about a file that was not kept. */
export const RECEIPT_AGAIN = 'معلش، ابعت صورة الإيصال هنا تاني عشان الفريق يراجع التحويل 🙏';
/** Owner 2026-12-24 (#156): a picture after the payment details that shows no transfer. */
export const notReceiptAr = (kind: 'image' | 'pdf'): string => `${kind === 'pdf' ? 'وصلني الملف' : 'وصلتني الصورة'} 👌 بس ${kind === 'pdf' ? 'ده' : 'دي'} مش إيصال تحويل. لو حوّلت، ابعت صورة الإيصال هنا. ولو لسه، قولي لو محتاج مساعدة في الدفع.`;
export const PAYMENT_RECEIVED = 'وصلني المرفق ✅ الفريق هيراجع التحويل ويأكدلك التفعيل.';
/** Audit #15: the screenshot's download failed — never claim it arrived. */
export const PAYMENT_MEDIA_MISSING = 'الصورة موصلتش عندي كويس 🙏 ابعتها تاني لو سمحت، وزميلنا هيتابع معاك تفعيل الاشتراك';
export const ACTIVE_VOICE_CONTROL_HINT = 'بياناتك بتتمسح وقت ما تطلب ده كتابة هنا. ولو عايز توقف الرسايل اكتب «وقف».';
// Review round 2, S1#14: a forward is screened and kept private (PLAN.md 548). Nothing applies to it, so the
// acknowledgement must not promise processing; the customer applies before the deadline.
export const FORWARD_ACK = 'وصلتني الوظيفة ✅ راجعتها ومالقيتش فيها حاجة مش مطمّنة. أنا مش بقدّم على الإعلانات اللي بتبعتهالي، فلو مناسبة ليك قدّم عليها بنفسك قبل ما التقديم يقفل.';
/** Audit #9: the copy Sanad screened may be incomplete — no reassurance, only the fee warning. */
export const FORWARD_ACK_UNVERIFIED = 'وصلتني الوظيفة ✅ أنا مش بقدّم على الإعلانات اللي بتبعتهالي، فلو مناسبة ليك قدّم عليها بنفسك قبل ما التقديم يقفل. وخلي بالك: أي جهة تطلب منك فلوس قبل الشغل (رسوم أو تأمين) متدفعلهاش.';
export const FORWARD_REJECTED = 'الإعلان ده فيه حاجات مش مطمّنة (زي طلب فلوس)، مش هقدّم عليه 🙏';
export const FORWARD_FAILED = 'مقدرتش أقرا الإعلان ده، ممكن تبعته كتابة؟';
export const FORWARD_DAILY_LIMIT = 'وصلت للحد اليومي لمراجعة الإعلانات 🙏 هقدر أراجع إعلانات تانية بكرة.';

export function previewMessageAr(result: PreviewResult, remoteOnly = false): string {
  if (result.status === 'none' || !result.items.length) return PREVIEW_NONE;
  const items = result.items.slice(0, FUNNEL_LIMITS.previewItems);
  const n = items.length;
  const countText = n === 1 ? 'فرصة' : n === 2 ? 'فرصتين' : '٣ فرص';
  const remote = items.filter(item => item.remote).length;
  // The work behind the list, only when the number says something.
  const reviewed = (result.reviewed ?? 0) >= 20 ? `راجعت ${result.reviewed} إعلان في مجالك و` : '';
  let text = `${reviewed}لقيتلك ${countText} حسب خبرتك 👇` + (!remoteOnly || remote === n ? '' : '\n' + (remote ? PREVIEW_FEW_REMOTE : PREVIEW_NO_REMOTE));
  for (const raw of items) {
    const item = { ...raw, titleAr: previewDisplayText(raw.titleAr, displayLimits.title),
      employerAr: raw.employerAr && previewDisplayText(raw.employerAr, displayLimits.employer),
      placeAr: raw.placeAr && previewDisplayText(raw.placeAr, displayLimits.place),
      reasonsAr: raw.reasonsAr.slice(0, 1).map(reason => previewDisplayText(reason, displayLimits.reason)) };
    // Bullets: under it, «1» and «2» choose the offer.
    text += `\n\n▪️ ${[bilingualTitle(item), item.employerAr, item.placeAr].filter(Boolean).join(' — ')}${onlyForAr(item)}${item.fresh ? ' 🆕' : ''}`;
    const reason = item.asksEnglish ? PREVIEW_ASKS_ENGLISH : item.near ? item.remote ? 'مكتوب في عنوانها إنها عن بُعد' : item.elsewhere ? 'في محافظة تانية، لو يناسبك الانتقال' : 'قريبة من مجالك، راجع الشروط' : item.reasonsAr[0];
    if (reason) text += '\n' + reason;
  }
  for (const item of items) {
    if (item.near || !item.contact || item.contact.value.length > displayLimits.contact) continue;
    const title = previewDisplayText(item.titleAr, displayLimits.title);
    text += item.contact.kind === 'url'
      ? `\n\n🔗 لينك التقديم على «${title}»\n${item.contact.value}`
      : `\n\n✉️ إيميل التقديم على «${title}»\n${item.contact.value}`;
    break;
  }
  return (text + (n > 1 ? '\n' + PREVIEW_FOOTER : '')).slice(0, displayLimits.message);
}

export const CV_HANDOFF_REASONS: readonly HandoffReason[] = ['cv_request', 'linkedin_request', 'both', 'no_cv', 'price_cv', 'mixed'];
export const HIGH_PRIORITY_REASONS: readonly HandoffReason[] = ['subscribe', 'price', 'payment', 'paywall_media', 'distress'];
export function handoffLineAr(reason: HandoffReason, moderatorActive: boolean): string {
  if (reason === 'ad_lead' || reason === 'moderator') return '';
  if (CV_HANDOFF_REASONS.includes(reason)) return moderatorActive ? HANDOFF_CV_ON_SHIFT : HANDOFF_CV_OFF_SHIFT;
  if (HIGH_PRIORITY_REASONS.includes(reason)) return moderatorActive ? HANDOFF_SUB_ON_SHIFT : HANDOFF_SUB_OFF_SHIFT;
  return reason === 'no_track' ? talentReferralAr() : HANDOFF_GENERIC;
}

// Reuse one formatter: allocating Intl formatters per turn exhausted production memory.
const cairoDayMonth = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'numeric' });
export function renewedAr(endsAtMs: number | null | undefined): string {
  return 'تم تجديد اشتراكك في سند ✅' + (endsAtMs ? ` لحد يوم ${cairoDayMonth.format(endsAtMs)}` : '') + '.';
}
export function expiredNoticeAr(atMs: number): string {
  return `اشتراكك في سند خلص يوم ${cairoDayMonth.format(atMs)}. تحب تجدّد؟ ابعت «اشترك» وحد من الفريق هيكلمك.`;
}
export const MASTER_CAPTION = 'ده الـ CV اللي هقدّم بيه 📄';
export const MASTER_REVIEW = 'راجعه كويس: الأسماء والتواريخ والأرقام.\n1️⃣ تمام\n2️⃣ عدّل';
/** #108: the first review after Sanad rewrote the wording says so, so the customer checks the new lines too. */
export const MASTER_REVIEW_POLISHED = 'حسّنت صياغة الـ CV من بياناتك بس، من غير ما أزوّد أي معلومة.\nراجعه كويس: الأسماء والتواريخ والأرقام، ولو فيه جملة مش مظبوطة قولي.\n1️⃣ تمام\n2️⃣ عدّل';
export const MASTER_EDIT_ASK = 'قولي إيه اللي محتاج يتعدّل في الـ CV (مثلاً: التاريخ في شركة X غلط)';
export function masterDutyQuestion(choices: DutyChoice[]): string {
  return ['المهام دي تبع أنهي شغلانة؟', ...choices.map(({ title, company }, i) =>
    `${i + 1}. ${[title, company].filter(Boolean).join(' — ')}`)].join('\n');
}
const otherEdit = 'في جزء مقدرتش أنفذه، ابعته لوحده بتفاصيله.';
export const MASTER_UNAPPLIED: Record<UnappliedEdit, string> = {
  experiences_more: 'عشان أضيف خبرة محتاج لكل واحدة: المسمى، الشركة، من امتى لامتى، وأهم مهامك. مش هضيف خبرة من عندي.',
  courses_more: 'ابعتلي اسم كل كورس والجهة اللي أخدته منها والسنة، وأنا أضيفهم.',
  education_details: 'تحب تضيف إيه في التعليم؟ مثلاً التقدير أو مشروع التخرج.',
  phone_missing: 'الرقم مش ظاهر لأنه مكانش في الـ CV. ابعت الرقم اللي عايزه يظهر وأنا أحطه.',
  skills_layout: `شكل المهارات — ${otherEdit}`,
  photo: `الصورة — ${otherEdit}`,
  other: otherEdit,
};
export function masterEditAsks(kinds: UnappliedEdit[] = [], languageAsk?: string): string {
  return [languageAsk, ...new Set(kinds.map(kind => MASTER_UNAPPLIED[kind]))].filter(Boolean).join('\n');
}
export const MASTER_EDIT_REASK = 'مقدرتش أحدد التعديل. اكتب اسم الجزء والقيمة الجديدة، مثلاً: غيّر تاريخ خبرتي في شركة النور إلى 2022 - 2025. وممكن تبعت تعديل واحد في كل رسالة.';
export const MASTER_ITEM_NOT_FOUND = 'ملقيتش البند ده في سيرتك الذاتية. تقصد أنهي بند؟ ابعت اسمه زي ما هو مكتوب، مثلاً: خبرتي في شركة النور.';
export const MASTER_VAGUE_ASK = 'عايز تغيّر إيه بالظبط؟ مثلاً: غيّر المسمى الوظيفي في شركة النور إلى محاسب أول. وممكن تبعت تعديل واحد في كل رسالة.';
export const MASTER_REAL_DETAILS = 'سند بيستخدم بس اللي إنت عملته فعلًا. ابعت تفاصيل خبرتك وشهاداتك الحقيقية عشان نضيفها.';
export const MASTER_ADD_GUIDES: Record<AddGuideSection, string> = {
  contact: 'ابعتلي الإيميل ورقم الموبايل اللي عايزهم يظهروا في الـ CV',
  activity: 'تمام 👍 ابعتلي النشاط أو العضوية في رسالة واحدة: اسم النشاط أو العضوية، الجهة أو المنظمة، والتاريخ زي ما عايزهم يظهروا في الـ CV. مثال: متطوع في بنك الطعام المصري، 2023.',
  experience: 'تمام 👍 ابعتلي الخبرة الجديدة في رسالة واحدة: المسمى الوظيفي، اسم الشركة، المدينة، من سنة كام لسنة كام، وأهم 2–3 مهام كنت بتعملها. مثال: مدير مصنع في مكة ستور، سوهاج، من 2022 لـ 2023، مسؤول عن الإنتاج والجودة.',
  course: 'تمام 👍 ابعتلي الكورس الجديد في رسالة واحدة: اسم الكورس أو الدورة، الجهة أو الأكاديمية، والسنة. مثال: كورس إدارة المشروعات، معهد ITI، 2023.',
  certification: 'تمام 👍 ابعتلي الشهادة الجديدة في رسالة واحدة: اسم الشهادة، الجهة المانحة، والسنة. مثال: شهادة PMP، معهد PMI، 2023.',
  skill: 'تمام 👍 ابعتلي المهارات الجديدة اللي عايز تضيفها في رسالة واحدة (افصل بينهم بفاصلة). مثال: Excel متقدم، تحليل البيانات، AutoCAD.',
  education: 'تمام 👍 ابعتلي المؤهل الدراسي الجديد في رسالة واحدة: الدرجة العلمية، التخصص، الجامعة أو المعهد، وسنة التخرج. مثال: بكالوريوس هندسة مدنية، جامعة القاهرة، 2020.',
  project: 'تمام 👍 ابعتلي المشروع الجديد في رسالة واحدة: اسم المشروع، ووصف مختصر لدورك فيه. مثال: مشروع تطوير نظام المخازن، مسؤول عن متابعة التنفيذ والتقارير.',
  language: 'تمام 👍 ابعتلي اللغة الجديدة ومستواك فيها في رسالة واحدة. مثال: الإنجليزية — جيد جداً.',
  generic: 'تمام 👍 ابعتلي التفاصيل اللي عايز تضيفها كاملة في رسالة واحدة (مثلاً: المسمى الوظيفي، الشركة، والتواريخ، أو اسم الكورس/المهارة) وأنا هضيفها ليك في الـ CV.',
};
export function masterAddGuideAr(section: AddGuideSection): string {
  return MASTER_ADD_GUIDES[section];
}
export const MASTER_EDIT_EXIT = 'مش قادر أفهم التعديل ده 🙏 لو حابب نسيب الـ CV زي ما هو ابعت 1، أو اكتب التعديل في جملة واحدة زي: غيّر المسمى في شركة النيل لـ مهندس موقع أول';
export const MASTER_KEEP = 'تمام 👍 هنسيبه زي ما هو.';
export const MASTER_JOBS_AFTER_APPROVAL = 'أول ما توافق على الـ CV ببعت لك الوظايف.';
export const MASTER_EXPERIENCE_ORDER = 'الخبرة في الـ CV دايمًا مترتبة من الأحدث للأقدم 👍';
export const MASTER_CONTACT_FALLBACK = 'تقدر تضيف بيانات التواصل بعدين عن طريق «2 عدّل».';
export function masterContactAsk(missing: readonly ('email' | 'phone')[]): string {
  const fields = missing.length === 2 ? 'الإيميل ورقم الموبايل' : missing[0] === 'email' ? 'الإيميل' : 'رقم الموبايل';
  return `عشان أصحاب الشغل يقدروا يكلموك، ابعتلي ${fields} اللي عايزهم في الـ CV (أو ابعت «تخطي» لو مش عايز)`;
}
export const PAYWALL_STATUS = 'الاشتراك لسه مش مفعّل. لو حوّلت، ابعت صورة التحويل هنا عشان الفريق يراجعها.';
export const ONBOARDING_STATUS = 'اشتراكك شغال ✅ هبدأ أبعتلك وظايف بعد ما نخلص الأسئلة دي وتوافق على الـ CV';
export function masterCorrectionLanguageAsk(lang: 'ar' | 'en', text: string): string {
  return `الجزء ده في الـ CV بتاعك ${lang === 'en' ? 'بالإنجليزي' : 'بالعربي'}، اكتبلي تعديل «${text.slice(0, 100)}» ${lang === 'en' ? 'بالإنجليزي' : 'بالعربي'} زي ما عايزه يظهر وقولي أنهي جزء (مثلاً: ${lang === 'en' ? 'job title: Site Engineer' : 'المسمى الوظيفي: مهندس موقع'}).`;
}

export const DIGEST_CLARIFY = 'تقصد أنهي أرقام من وظايف النهارده؟ لو مفيش قائمة مفتوحة النهارده، استنى القائمة الجديدة.';
/** Configured HH:mm wall time, keeping the existing Egyptian wording and Western digits. */
function localTimeAr(hhmm: string): string {
  const [hour, minute] = hhmm.split(':').map(Number);
  const period = hour === 0 ? 'بالليل' : hour < 6 ? 'الفجر' : hour < 12 ? 'الصبح' : hour < 15 ? 'الضهر' : hour < 18 ? 'العصر' : 'بالليل';
  return `الساعة ${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, '0')}` : ''} ${period}`;
}
const weekdaysAr: Record<ReturnType<typeof businessWeekday>, string> = {
  sunday: 'الأحد', monday: 'الاتنين', tuesday: 'التلات', wednesday: 'الأربع', thursday: 'الخميس',
  friday: 'الجمعة', saturday: 'السبت',
};
function listTimeAr(nextAtMs: number | null, nowMs: number): string | null {
  if (nextAtMs === null || !Number.isFinite(nextAtMs) || nextAtMs <= nowMs) return null;
  const today = businessYmd(nowMs), next = businessYmd(nextAtMs);
  const day = next === today ? 'النهارده' : next === nextCairoYmd(today) ? 'بكرة' : weekdaysAr[businessWeekday(nextAtMs)];
  return `${day} ${localTimeAr(formatBusinessTime(nextAtMs))}`;
}
export function firstListAr(nextAtMs: number | null, nowMs: number): string {
  const time = listTimeAr(nextAtMs, nowMs);
  return time ? `أول قايمة وظايف هتوصلك ${time} 📋` : '';
}
export function jobsScheduleAr(nextAtMs: number | null, nowMs: number, gmailConnected: boolean, preparing = false): string {
  if (preparing) return 'قايمة النهارده بتتجهز وهتوصلك خلال شوية 📋';
  const known = nextAtMs !== null && Number.isFinite(nextAtMs) && nextAtMs > nowMs;
  // Unknown schedule: no hour at all. The owner can move digestAtLocal, so a default hour could be wrong.
  const time = known ? localTimeAr(formatBusinessTime(nextAtMs)) : '';
  let text = known
    ? `قايمة الوظايف بتوصلك كل يوم شغل ${time} بتوقيت القاهرة (ما عدا الجمعة والسبت والإجازات الرسمية).`
    : 'قايمة الوظايف بتوصلك كل يوم شغل (ما عدا الجمعة والسبت والإجازات الرسمية).';
  if (known) {
    text += ` القايمة الجاية: ${listTimeAr(nextAtMs, nowMs)} 📋`;
  }
  return text + (gmailConnected ? '' : `\n${GMAIL_CONNECT_HINT}`);
}
const dailyDisplayText = (text: string) => stripInvisibleMarks(text).replace(/\s+/g, ' ');
export function digestTextAr(items: readonly DigestItem[]): string {
  // Midnight is the end of the day, not its first minute.
  const last = (time: string) => time === '00:00' ? '24:00' : time;
  const deadline = items.map(item => item.replyDeadlineLocal ?? DEFAULT_ALLOC_CONFIG.ackDeadlineLocal).sort((x, y) => last(x) < last(y) ? -1 : 1)[0] ?? DEFAULT_ALLOC_CONFIG.ackDeadlineLocal;
  const line = (item: DigestItem) => Array.from(dailyDisplayText(`${item.n}. ${item.channel === 'email' ? '📧 إيميل' : '📎 تقدّم بنفسك'} — ${item.title} — ${item.employerLabel}`)).slice(0, 80).join('')
    + (item.channel === 'email' && item.destinationDomain ? ` — هيتبعت على: ${dailyDisplayText(item.destinationDomain)}` : '')
    + (item.auto ? ' (هيتبعت تلقائي)' : '');
  const lines: string[] = [];
  for (const item of items) {
    lines.push(line(item));
    // DECISIONS #82: a kit item shows its apply link in the morning list itself.
    if (item.channel === 'kit' && item.applyUrl) lines.push(`🔗 لينك التقديم: ${dailyDisplayText(item.applyUrl)}`);
  }
  return [`وظايف النهارده (${items.length}):`, ...lines,
    ...(items.some(i => i.auto) ? ['الوظايف المعلّمة تلقائي هتتقدّم بعد ساعتين من وصول الرسالة دي ليك، إلا لو تبعت «الغي» ورقمها (مثلاً «الغي 2»)، أو «لا» لإلغاء الكل. ابعت أرقام الباقي للموافقة عليها.']
      : [`ابعتلي أرقام اللي موافق عليها (مثلاً 1 3) أو «كله». اللي مش هتختاره مش هيتبعت. آخر ميعاد ${localTimeAr(deadline)}.`]),
    ...(items.some(i => i.test) ? ['🧪 ده اختبار: إيميلات التقديم بتروح لصندوق فريق سند للتجربة، مش للشركة. ملفات «تقدّم بنفسك» روابطها حقيقية، ولو قدّمت منها يبقى تقديم حقيقي.'] : [])].join('\n');
}
/** `deliveredNow`: item numbers whose kit rides in this same turn (DECISIONS #83). They are
 * acknowledged as delivered, never promised for the evening summary. */
export function digestReplyAr(result: DigestReply, deliveredNow: readonly number[] = []): string {
  if (result.kind === 'closed') return DIGEST_CLOSED;
  if (result.kind === 'clarify') return DIGEST_CLARIFY;
  if (result.declined && !result.refused.length) return 'تمام، مش هقدّم على حاجة النهارده.';
  const later = result.approved.filter(n => !deliveredNow.includes(n));
  const now = result.approved.filter(n => deliveredNow.includes(n));
  const lines = later.length ? [`تمام ✅ هقدّم على: ${later.join('، ')}. هبعتلك ملخص ${localTimeAr(result.summaryAtLocal ?? DEFAULT_DAILY_CONFIG.summaryAtLocal)}.`] : [];
  if (now.length) lines.push(`تمام ✅ ملف رقم ${now.join('، ')} ولينك التقديم بتوعه وصلوك تحت 👇`);
  if (result.awaitingReview.length) lines.push(`تمام ✅ سجلنا موافقتك على: ${result.awaitingReview.join('، ')}. فريقنا هيراجع الطلبات دي الأول، واللي يعدّي المراجعة هيتبعت.`);
  const sentKits = (result.alreadySent ?? []).filter(i => i.channel === 'kit').map(i => i.n);
  const sentEmails = (result.alreadySent ?? []).filter(i => i.channel === 'email').map(i => i.n);
  if (sentKits.length) lines.push(sentKits.length === 1 ? `ملف رقم ${sentKits[0]} اتبعتلك قبل كده 👆` : `ملفات رقم ${sentKits.join('، ')} اتبعتولك قبل كده 👆`);
  if (sentEmails.length) lines.push(sentEmails.length === 1 ? `رقم ${sentEmails[0]} موافقتك عليه متسجلة قبل كده ✅` : `رقم ${sentEmails.join('، ')} موافقتك عليهم متسجلة قبل كده ✅`);
  for (const item of result.refused) lines.push(['approval_deadline', 'ack_deadline', 'closed'].includes(item.reason)
    ? `رقم ${item.n} خلص ميعاده` : `رقم ${item.n} مش متاح دلوقتي، الفريق هيراجعه.`);
  if (result.test && (result.approved.length || result.awaitingReview.length)) lines.push('🧪 (اختبار: الإيميل هيروح لصندوق فريق سند، مش للشركة)');
  return lines.join('\n');
}

export const DIGEST_CLOSED = 'قائمة النهارده اتقفلت. بكرة توصلك قائمة جديدة.';
export const BOUNCE_OR_DIGEST = 'الرقم من ملخص امبارح ولا من قائمة النهارده؟ للتقديم ردّ على القائمة بالرقم.';
export const BOUNCE_SUMMARY_CLARIFY = 'أنهي رقم ومن ملخص أنهي يوم؟ ردّ على الملخص نفسه بـ «الإيميل رجع» ومعاها الرقم.';
export const BOUNCE_NOT_FOUND = 'مش لاقي إيميل اتبعت نقدر نربط بيه البلاغ.';
export const BOUNCE_CONFIRMED = 'تمام، وقفنا الإرسال للإيميل ده عندك، والبلاغ مستني مراجعة الفريق.';
export const OUTCOME_CLARIFY = 'تقصد أنهي أرقام من تقرير الأسبوع اللي وصلك؟';
export const OUTCOME_NONE = 'تمام. لو حد كلمك بعد كده ابعتلي رقمه من التقرير.';
export const OUTCOME_RECORDED = 'تمام، سجلت إنهم تواصلوا معاك.';
export const OUTCOME_ALREADY = 'الرد ده متسجل قبل كده، شكرًا ليك.';
export const KIT_SUBMISSION_WHICH = 'قدّمت على أنهي رقم من ملفات التقديم؟ ابعت مثلاً «قدّمت 2».';
export const KIT_SUBMISSION_AMBIGUOUS = 'عندك أكتر من ملف تقديم بنفس الرقم. اعمل رد (Reply) على ملف الـ PDF نفسه واكتب «قدّمت».';
export function kitSubmissionReplyAr(n: number, result: 'recorded' | 'already' | 'not_found'): string {
  return result === 'recorded' ? `تمام، سجلت إنك قدّمت على رقم ${n}.`
    : result === 'already' ? `تقديمك على رقم ${n} متسجل قبل كده.` : `مش لاقي ملف تقديم وصلك برقم ${n} في آخر 14 يوم.`;
}
const summaryLine = (item: { n: number; title: string; employerLabel: string }) =>
  `${item.n}. ${dailyDisplayText(item.title).slice(0, 80)} — ${dailyDisplayText(item.employerLabel).slice(0, 60)}`;
export function bounceClarifyAr(sent: readonly SummarySent[]): string {
  return ['أنهي إيميل رجع؟ ابعت رقمه من دول:', ...sent.map(summaryLine)].join('\n');
}
/** For somebody who never connected: nothing to renew (owner, Dec 29, #186). The link is under it. */
export const GMAIL_FIRST_CONNECT = 'عشان أقدّم من إيميلك على الوظايف اللي بالإيميل، اربط Gmail من هنا:';
export function summaryGmailReconnectAr(): string {
  return `ربط Gmail محتاج يتجدّد عشان أقدّم من إيميلك. ${GMAIL_CONNECT_HINT}`;
}
export function summaryTextAr(summary: Summary): string {
  const lines = ['ملخص النهارده:'];
  if (summary.sent.length) lines.push('قائمة الإيميلات اللي اتبعتت:', `اتبعت ${summary.sent.length} إيميل:`, ...summary.sent.map(summaryLine),
    'لو إيميل رجع، ابعت «الإيميل رجع 1» برقم الوظيفة من قائمة الإيميلات اللي اتبعتت.');
  if (summary.unanswered) lines.push(`${summary.unanswered} وظيفة إيميل خلص ميعادها من غير موافقة.`);
  if (summary.kits.length) lines.push('قائمة ملفات التقديم:', `معاك ${summary.kits.length} ملف تقديم، ابعتهم بنفسك من الروابط اللي معاهم.`, ...summary.kits.map(summaryLine),
    'لما تقدّم بنفسك، ابعت «قدّمت 1» برقم الوظيفة من قائمة ملفات التقديم.');
  if (summary.reviewing) lines.push(`${summary.reviewing} من الطلبات اللي وافقت عليها لسه بيراجعها فريقنا قبل ما تتبعت، وهتوصلك أول ما المراجعة تخلص.`);
  if (summary.rejected) lines.push(`${summary.rejected} وظيفة شلناها بعد مراجعة الجودة ومش هتتبعت.`);
  // S3#16: a definite Gmail refusal is a failure, not a cancellation; the customer can still apply on their own.
  if (summary.failed) lines.push(`${summary.failed} من الإيميلات اللي وافقت عليها الإرسال فشل فيها ومتبعتتش. لو لسه عايز الوظيفة دي قدّم عليها بنفسك.`);
  if (summary.weekly) {
    lines.push(`الأسبوع ده: ${summary.weekly.emailsSent} إيميل اتبعت، و${summary.weekly.kitsDelivered} ملف تقديم وصلك.`,
      ...(summary.weekly.asked.length ? ['قائمة متابعة الأسبوع:'] : []), ...summary.weekly.asked.map(summaryLine));
    if (summary.weekly.asked.length) lines.push('حد كلمك؟ ابعت الأرقام من قائمة متابعة الأسبوع (مثلاً 2 5)، أو «انترفيو 2» برقم الوظيفة من قائمة متابعة الأسبوع لو عندك مقابلة، أو «محدش».');
  }
  lines.push(...summary.extras);
  if (summary.sent.length && (summary.sent.some(i => i.test) || summary.kits.some(i => i.test))) lines.push('🧪 دي إيميلات اختبار: اتبعتت لصندوق فريق سند، مش للشركات.');
  return lines.join('\n');
}
export const MASTER_APPROVAL_REMINDER = 'لسه مستني موافقتك على الـ CV اللي بعتهولك علشان أبدأ أبعتلك وظايف 🙏\nابعت 1️⃣ لو تمام أو 2️⃣ لو عايز تعدّل حاجة.';

/** DECISIONS #85: sent once when the day's list is stalled on the master-translation review.
 * The owner is reviewing this wording; change it here only. It promises no job, salary or interview. */
export const DIGEST_DELAYED_AR = 'معلش 🙏 قايمة وظايف النهارده اتأخرت لأننا لسه بنراجع ترجمة سيرتك الذاتية. أول ما الترجمة تتعتمد هنجهّزلك قايمة جديدة ونبعتها لك. مفيش حاجة مطلوبة منك دلوقتي.';

/** DECISIONS #84: a Telegram posting's stored text is the apply route itself (the post is the
 * announcement), and so is a page of the ministry's bulletin (#160): a number to call and an
 * address. Other sources already carry a real apply link. Capped so one long post
 * cannot flood the chat. */
export function kitPostText(posting: { source?: unknown; description?: unknown } | undefined): string | undefined {
  if (!posting || (posting.source !== 'telegram' && posting.source !== 'bulletin') || typeof posting.description !== 'string') return undefined;
  const text = posting.description.trim();
  return text ? text.slice(0, 2000) : undefined;
}

/** The follow-up message that rides with a delivered kit: the apply link when the caption does
 * not already carry it, the cover letter, and — for Telegram postings — the announcement text
 * itself, verbatim. */
export function kitDeliveryTextAr(kit: SummaryKit, caption: string): string {
  const link = caption.includes(kit.applyUrl) ? '' : `${kit.applyUrl}\n`;
  const post = kit.postText ? `\n\nنص إعلان الوظيفة:\n${kit.postText}` : '';
  return `${link}لو الموقع طلب خطاب تقديم، انسخ النص ده:\n\n${kit.coverText}${post}`;
}

export const INTERVIEW_SKIP = '(أو ابعت «تخطي»)';
/** The same without the way out: the name is not skipped (#184). */
export const INTERVIEW_RETRY_NAME = 'معلش ماعرفتش أضيف ده 🙏 ابعته تاني في سطر واحد.';
export const INTERVIEW_RETRY = 'معلش ماعرفتش أضيف ده 🙏 ابعته تاني في سطر واحد، أو ابعت «تخطي».';
/** Audit #23: an answer over the correction limit; no retry is spent. */
export const INTERVIEW_TOO_LONG = 'الرسالة طويلة شوية 🙏 ابعتها على جزئين: الجزء الأول دلوقتي، وبعده الجزء التاني.';
export const INTERVIEW_SECOND_PART = 'تمام ✅ ابعت الجزء التاني.';
export const INTERVIEW_GAVE_UP = 'معلش برضه ماعرفتش أضيفه 🙏 هكمّل من غيره، ولما يوصلك الـ CV تقدر تختار «عدّل» وتضيفه.';
export const INTERVIEW_SUGGESTION_EDIT = 'ابعت الصياغة اللي تناسبك. ' + INTERVIEW_SKIP;
/** Sent once, before the first interview prompt (DECISIONS #91). */
export const INTERVIEW_INTRO = 'قبل ما أعملك الـ CV، محتاج منك كام حاجة صغيرة عشان يطلع قوي ويقنع أصحاب الشغل 💪 سؤال سؤال.';
export function interviewPrompt(gap: import('../cv/gaps').MasterGap, role: string): string {
  const contact = gap.label === 'email' ? 'الإيميل' : gap.label === 'phone' ? 'رقم الموبايل' : 'الإيميل ورقم الموبايل';
  const questions: Record<import('../cv/gaps').GapKind, string> = {
    contact: `عشان أصحاب الشغل يقدروا يكلموك، ابعتلي ${contact} اللي عايزهم في الـ CV.`,
    headline: `تحب المسمى الوظيفي يبقى إيه؟${role ? ` مثلاً: ${role}.` : ""}`,
    dates: `اشتغلت من إمتى لإمتى في «${gap.label ?? ''}»؟`,
    tasks: `كنت بتعمل إيه في «${gap.label ?? ''}»؟ ابعت أهم مهمتين أو أكتر.`,
    education: 'ابعت مؤهلك، التخصص، الجامعة أو المعهد، وسنة التخرج.',
    graduation_project: 'مشروع تخرجك كان إيه ودورك فيه؟',
    training: 'عملت تدريب؟ ابعت المسمى، المكان، المدة، وإيه اللي عملته.',
    courses: 'خدت كورسات أو شهادات؟ ابعت الاسم والجهة والسنة لو فاكرها.',
    languages: 'بتتكلم لغات إيه ومستواك في كل لغة؟',
    skills: 'ابعت المهارات والبرامج اللي بتستخدمها، وافصل بينهم بفاصلة.',
    projects: 'اشتغلت على مشاريع؟ ابعت اسم المشروع ودورك فيه.',
    summary: 'اكتب في سطرين نبذة عنك: تخصصك، وخبرتك، وأهم حاجة بتعرف تعملها.', name: 'اسمك إيه زي ما تحب يظهر في الـ CV؟',
    linkedin: 'لو عندك حساب على LinkedIn ابعتلي اللينك بتاعه عشان يظهر في أول الـ CV، أصحاب الشغل بيدوروا عليه.',
  };
  // Every question says how to skip it, except the name: no CV goes out without one (#184).
  return gap.kind === 'name' ? questions.name : questions[gap.kind] + ' ' + INTERVIEW_SKIP;
}
/** DECISIONS #92: a drafted line enters the CV only after «1». The heading says what the lines are and where they go. */
export function interviewSuggestion(lines: string[], gap?: import('../cv/gaps').MasterGap): string {
  const heading = gap?.kind === 'summary' ? gap.label === 'years' ? 'دي نبذة مقترحة فيها سنين خبرتك، هتحل مكان النبذة اللي في الـ CV:'
    : 'دي نبذة مقترحة عنك من بياناتك، تتحط في أول الـ CV:'
    : `دي مهام معتادة لشغلك${gap?.label ? ` في «${gap.label}»` : ''}، تحب أحطها؟`;
  return [heading, ...lines.map(l => `• ${l}`), '1 تمام / 2 عدّل / 3 شيلهم', INTERVIEW_SKIP].join('\n');
}
