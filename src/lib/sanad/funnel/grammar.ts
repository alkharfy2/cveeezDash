import type { PaymentMethodId } from '../plans/types';
import { normalizeDigits, normalizeLoose, normalizeText, stripInvisibleMarks } from '../../funnel/arabic';
import { hasOptOutMention, isOptOutMessage } from '../../whatsapp/opt-out';
import { classifyRole } from '../jobs/roles';
import type { DigestSelection } from '../daily/types';
import type { DutyChoice } from '../cv/types';

const statusLinkPhrases = ['حالتي', 'الحالة', 'رابط الحالة', 'رابط المتابعة', 'ابعتلي الرابط', 'رابط جديد'].map(normalizeText);
export const statusLinkRequest = (text: string): boolean => statusLinkPhrases.includes(normalizeText(text));
// Phase C: exact short commands only, so a sentence that merely mentions «الإيميل» is never a command.
const mailWords = ['الايميل', 'الإيميل', 'الميل', 'جيميل', 'جي ميل', 'gmail', 'الجيميل', 'ايميلي', 'إيميلي'];
const gmailConnectPhrases = [...mailWords.flatMap(w => [`اربط ${w}`, `اربطلي ${w}`, `ربط ${w}`]), 'لينك الربط', 'connect gmail'].map(normalizeText);
const gmailDisconnectPhrases = [...mailWords.flatMap(w => [`افصل ${w}`, `افصلي ${w}`, `فصل ${w}`, `الغي ربط ${w}`, `شيل ${w}`]),
  'disconnect gmail'].map(normalizeText);
const trailingDecoration = /[\s.!؟?،,…\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]+$/u;
const negativeMarker = /[👎❌✖🚫⛔🙅]/u;
/** Check intent before loose normalization can erase a question or a reaction. */
export function approvalCore(text: string): string | null {
  if (negativeMarker.test(text) || /[?؟❓❔]/u.test(text)) return null;
  const core = stripInvisibleMarks(text).replace(/(?:[\s.!،,…]|[👍👌🙏]\p{Emoji_Modifier}?|[✅✔❤♥]\uFE0F?)+$/u, '');
  return /\p{Extended_Pictographic}|\p{Emoji_Modifier}/u.test(core) ? null : core;
}
const commandText = (text: string) => normalizeText(stripInvisibleMarks(text).replace(trailingDecoration, ''));
const humanHandoffPhrases = [
  'عايز أكلم حد', 'عاوز أكلم حد', 'ممكن أكلم حد', 'عايزة أكلم حد', 'عاوزة أكلم حد', 'محتاج أكلم حد', 'محتاجة أكلم حد', 'عايز أكلم موظف', 'عاوز أكلم موظف', 'ممكن أكلم موظف',
  'عايز أكلم إنسان', 'عايز أكلم بني آدم', 'عايز أكلم حد من الفريق', 'عايز أكلم حد من الدعم',
  'عايز خدمة العملاء', 'حولني لموظف', 'حولني لبني آدم', 'محتاج مساعدة بشرية',
  'human', 'human agent', 'talk to a human', 'speak to a human', 'speak to an agent',
].map(normalizeText);
/** Exact short requests only: a CV or job post mentioning a person is not a handoff command. */
/** «عايز أكلم حد مش روبوت»: a person is what they ask for. */
const NOT_A_BOT = /(?:^| )(?:مش|بلاش|من غير|غير)(?: (?:عايز|عاوز)\S?)?(?: [ات]?كلم)?(?: مع)? (?:روبوت|ربوت|بوت|ذكا\S* \S*صطناعي\S*)(?= |$)/u;
const personNotBot = (value: string): boolean => value.split(' ').length <= 12 && NOT_A_BOT.test(value) && /(?:^| )(?:حد|موظف\S*|انسان|بني ادم|شخص|مس\S{0,2}ول\S*)(?= |$)/u.test(value.replace(NOT_A_BOT, ' '));
export const humanHandoffRequest = (text: string): boolean => humanHandoffPhrases.includes(commandText(text)) || personNotBot(normalizeLoose(text))
  // «اكلم موظف», «ممكن حد يكلمني», «ابعتولي رقم موظف» (campaign 2026-12-23: «اكلم موظف» got how the service works, twice).
  || /^(?:(?:لو سمحت\S?|من فضلك|طيب|طب|بس|لا|انا|ممكن|عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه|ياريت|يا ريت|ينفع|خليني|و) )*(?:(?:[اين]?كلم|[اين]?تكلم مع|[ات]?تواصل مع|حول(?:ني|وني) (?:ل|علي)?|(?:(?:ابعت|هات)\S* )?رقم) ?(?:ال)?(?:موظف\S*|مس\S{0,2}ول\S*|انسان|بني ادم|حد (?:من (?:ال)?(?:فريق|شركه|موظفين|خدمه)(?: عملا)?|مس\S{0,2}ول|موظف|حقيقي|بجد|من عندكم|عندكم)|خدمه عملا)|(?:حد|موظف|مس\S{0,2}ول)(?: من \S+)? (?:يكلمني|يتواصل معايا|يرد عليا|يتصل بيا))(?: (?:لو سمحت\S?|من فضلك|بقي|ضروري|دلوقتي))*$/u.test(normalizeLoose(stripInvisibleMarks(text)));
export const gmailConnectRequest = (text: string): boolean => gmailConnectPhrases.includes(commandText(text))
  || gmailConnectPhrases.includes(commandText(text).replace(/^(?:عايز|عاوز|عايزه|ممكن)\s+/u, ''));
export const gmailDisconnectRequest = (text: string): boolean => gmailDisconnectPhrases.includes(commandText(text));
export const gmailHelpRequest = (text: string): boolean => text.trim().length < 160
  && /(?:ايميل|الايميل|جيميل|gmail)/iu.test(normalizeLoose(text))
  && /(?:^| )(?:ازاي|كيف|فين|لينك|مربوط|مش شغال|how|connect)(?= |$)/iu.test(normalizeLoose(text));

export function autopilotReply(text: string): string | null {
  const value = normalizeText(stripInvisibleMarks(text));
  if (approvalCore(text) === null) return null;
  // #55: an explicit «1» only. «تمام»/«اه»/«موافق» are everyday acknowledgements and must never become Gmail-send consent.
  return ['1', 'شغّل التلقائي', 'شغل التلقائي'].map(normalizeText).includes(value) ? value : null;
}
export const autopilotStart = (text: string): boolean => normalizeText(stripInvisibleMarks(text)) === normalizeText('شغّل التلقائي');
export const autopilotStop = (text: string): boolean => ['وقّف التلقائي', 'وقف التلقائي', 'بطّل التلقائي'].map(normalizeText).includes(commandText(text));
export function autopilotCancel(text: string): { numbers: number[] } | { all: true } | null {
  const value = normalizeText(stripInvisibleMarks(text));
  if (negativeMarker.test(value)) return null;
  for (const word of ['الغي', 'متبعتش', 'لا'].map(normalizeText)) {
    if (!value.startsWith(`${word} `)) continue;
    const rest = value.slice(word.length).trim().replace(/^رقم\s+/u, '')
      .replace(trailingDecoration, '');
    const selection = digestSelection(rest);
    // «الغي كله» / «الغي الكل»: cancel the whole open list (only for the explicit cancel verbs, never «لا كله»).
    if (word !== normalizeText('لا') && (['كله', 'الكل'].map(normalizeText).includes(rest) || selection?.kind === 'all')) return { all: true };
    if (selection?.kind === 'numbers' && selection.numbers.every(n => Number.isSafeInteger(n) && n > 0)) return { numbers: selection.numbers };
  }
  return null;
}

/** Normalize the phrases AND customer text identically; Arabic letters have no JS word boundary. */
const bouncePhrases = ['الإيميل رجع', 'الايميل رجع', 'الميل رجع', 'رجعلي الإيميل', 'جالي إن الإيميل مارحش',
  'جالي إن الإيميل ما راحش', 'bounce'].map(normalizeText);
export function bounceReport(text: string): { n: number | null } | null {
  const value = commandText(text);
  for (const phrase of bouncePhrases) {
    if (value === phrase) return { n: null };
    const tail = value.startsWith(`${phrase} `) ? value.slice(phrase.length).trim().replace(/^رقم\s+/u, '') : '';
    if (/^[1-9]\d*$/.test(tail) && Number.isSafeInteger(Number(tail))) return { n: Number(tail) };
    const prefix = value.endsWith(` ${phrase}`) ? value.slice(0, -phrase.length).trim().replace(/^رقم\s+/u, '') : '';
    if (/^[1-9]\d*$/.test(prefix) && Number.isSafeInteger(Number(prefix))) return { n: Number(prefix) };
  }
  const numbered = /^رقم\s+([1-9]\d*)\s+رجع$/u.exec(value);
  return numbered && Number.isSafeInteger(Number(numbered[1])) ? { n: Number(numbered[1]) } : null;
}
export type OutcomeReport = { kind: 'none'; explicit: boolean } | { kind: 'called' | 'interview'; numbers: number[]; explicit: boolean };
export function outcomeReport(text: string): OutcomeReport | null {
  if (negativeMarker.test(text)) return null;
  const value = normalizeText(text).trim();
  if (['محدش', 'لا', 'لسه'].map(normalizeText).includes(value)) return { kind: 'none', explicit: value !== normalizeText('لا') };
  // Only interview wording is explicit. «اه 2» / «ايوه 1 3» also reads as "yes, job 2" while a digest is open, so it
  // follows the bare-number rule (weekly list only after today's summary turn), never recording a call early.
  const patterns = [
    { words: ['انترفيو', 'مقابلة', 'عندي مقابلة من'], kind: 'interview' as const, explicit: true },
    { words: ['اه', 'ايوه', 'نعم'], kind: 'called' as const, explicit: false },
  ];
  for (const { words, kind, explicit } of patterns) for (const word of words.map(normalizeText)) {
    if (!value.startsWith(`${word} `)) continue;
    const selection = digestSelection(value.slice(word.length).trim().replace(/^رقم\s+/u, ''));
    if (selection?.kind === 'numbers') return { kind, numbers: selection.numbers, explicit };
  }
  const suffix = /^رقم\s+(\d+)\s+كلموني$/u.exec(value);
  if (suffix) return { kind: 'called', numbers: [Number(suffix[1])], explicit: true };
  const selection = digestSelection(value);
  return selection?.kind === 'numbers' ? { kind: 'called', numbers: selection.numbers, explicit: false } : null;
}

/** Strict list grammar: unrelated text can never become approval. Range is checked against the stored digest. */
export function digestSelection(text: string): DigestSelection | null {
  const clean = stripInvisibleMarks(text);
  if (negativeMarker.test(clean)) return null;
  if (['ولا واحدة', 'لا'].some(v => normalizeLoose(commandText(clean)) === normalizeLoose(v))) return { kind: 'none' };
  const core = approvalCore(clean);
  if (core === null) return null;
  const value = normalizeDigits(core.trim());
  if (normalizeLoose(value) === normalizeLoose('كله')) return { kind: 'all' };
  if (!/^\d+(?:(?:\s+|\s*[,،]\s*|\s*و\s*)\d+)*$/.test(value)) return null;
  return { kind: 'numbers', numbers: [...new Set(value.match(/\d+/g)!.map(Number))] };
}

export function kitSubmission(text: string): { kind: 'which' } | { kind: 'numbers'; numbers: number[] } | null {
  const value = normalizeText(stripInvisibleMarks(text));
  if (approvalCore(text) === null) return null;
  if (commandText(value) === 'قدمت') return { kind: 'which' };
  if (!value.startsWith('قدمت ')) return null;
  const selection = digestSelection(value.slice('قدمت '.length).replace(/^(?:علي|ع)\s+/u, '').replace(/^رقم\s+/u, ''));
  return selection?.kind === 'numbers' && selection.numbers.every(n => Number.isSafeInteger(n) && n > 0) ? selection : null;
}

const list = (entries: string): string[] => entries.split(' · ').map(normalizeLoose);
const fillers = list('يا فندم · لو سمحت · please');
function exactText(text: string): string {
  let value = normalizeLoose(text);
  let previous: string;
  do {
    previous = value;
    for (const filler of fillers) {
      if (value.endsWith(` ${filler}`)) value = value.slice(0, -filler.length).trim();
    }
  } while (value !== previous);
  return value;
}
const jobsWhenObjects = new Set(list('وظايف · وظائف · الوظايف · الوظائف · قايمة · قائمة · القايمة · ليستة · لستة · شغل'));
const jobsWhenDelivery = new Set(list('هيبعتولي · هتبعتولي · هيبعتوا · هتبعتوا · بيبعتوا · هيوصلوا · هيوصلولي · وبتيجي · هتبعت · هتبعتلي · هتبعتها · هتبعتهم · هتبعتهالي · تبعت · تبعتلي · تبعتها · بتبعت · بتبعتلي · بتتبعت · هتتبعت · هتوصل · هيوصل · توصل · توصلي · هتوصلني · هتوصلي · بتوصل · بتوصلي · بتيجي · هتيجي · تيجي · استلم · هستلم · استلمها · استلمهم · ابدأ · هبدأ · هتبدأ · تبدأ · تقدملي · هتقدملي'));
const jobsWhenTiming = new Set(list('امتى · امتي · إمتى · متى · فين'));
/** «بتيجي الساعة كام» asks for a time too; «كام» alone does not. */
const jobsWhenClock = list('الساعه · كام');
const jobsWhenMissing = new Set(list('مفيش · مبعتليش · مابعتليش · بعتليش · مبعتش · مابعتش · موصلتش · ماوصلتش'));
const jobsWhenTokens = new Set([...jobsWhenObjects, ...jobsWhenDelivery, ...jobsWhenTiming, ...jobsWhenMissing,
  ...jobsWhenClock, ...list('انا · انت · حضرتك · هو · هي · لسه · ليه · ما · مش · طب · طيب · دلوقتي · بقى · بقا · ممكن · عايز · عاوز · اعرف · لو · سمحت · من · فضلك · يا · فندم · سند · بس'
    + ' · دي · ده · كل · يوم · يوميا · ولا · ايه · بالظبط · بالضبط · الوظايف · الوظائف · القايمه · القائمه')]);
/** Bounded schedule question, never a sentence merely containing a jobs/time fragment. */
export function jobsWhenQuestion(text: string): boolean {
  if (text.trim().length >= 160 || looksLikeJobPost(text)) return false;
  const tokens = normalizeLoose(text).split(' ').filter(Boolean);
  if (!tokens.length || tokens.length > 18 || !tokens.every(t => jobsWhenTokens.has(t))) return false;
  const object = tokens.some(t => jobsWhenObjects.has(t));
  const timing = tokens.some(t => jobsWhenTiming.has(t)) || jobsWhenClock.every(t => tokens.includes(t));
  return timing && (object || tokens.some(t => jobsWhenDelivery.has(t)))
    || object && tokens.some(t => jobsWhenMissing.has(t));
}

const exact = (text: string, entries: readonly string[]): boolean => entries.includes(exactText(text));
const privacy = list('خصوصية · سياسة الخصوصية · تفاصيل الخصوصية · بياناتي فين · بتعملوا ايه ببياناتي · privacy');
const consentDetails = list('تفاصيل · تفاصيل الموافقة · موافق على ايه · اوافق على ايه · تفاصيل اكتر');
// At the consent question only: «explain it» gets the full notice instead of the bare «ابعت 1 أو 2» (campaign 2026-12-21:
// «ممكن توضيح اكتر», «تفاصيل اكثر», «مش فاهم» got the re-ask or the pitch). Still counted as unknown by the engine, so a
// customer who stays confused after the details reaches a human.
const consentClarify = list('مش فاهم حاجه خالص · مش فاهمه خالص · يعني ايه بالظبط · مش فاهم قصدك · مش فاهمه قصدك · مش فاهم الكلام · ازاي يعني · تفاصيل اكثر · ممكن تفاصيل · ممكن تفاصيل اكتر · ممكن تفاصيل اكثر · مش فاهمه حاجه · ' +
  'توضيح · توضيح اكتر · توضيح اكثر · ممكن توضيح · ممكن توضيح اكتر · ممكن توضيح اكثر · وضح · وضح اكتر · وضحلي · وضحي · ممكن توضح · ' +
  'اشرح · اشرحلي · ممكن تشرح · ممكن تشرحلي · مش فاهم · مش فاهمه · مش فاهم حاجه · مفهمتش · مافهمتش · يعني ايه · يعني ايه الكلام ده · ايه ده');
const moreDetailsWords = list('تفاصيل الشغل · تفاصيل الشغل ايه · ايه تفاصيل الشغل · تفاصيل عن الشغل · تفاصيل الوظيفه · تفاصيل الوظايف · تفاصيله ايه · تفاصيله اي · تفاصيلها ايه · شغل ايه ده · ده شغل ايه · شغل زي ايه · شغل زي اي · ترشيحات ايه · ترشيحات ايه بالظبط · طبيعه الشغل · طبيعه الشغل ايه · طبيعه الشغل ازاي · طبيعه الشغل ازي · ايه طبيعه الشغل · توضيح اكتر · ممكن توضيح · ممكن توضيح اكتر · ممكن توضح · تفاصيل · تفاصيل اكتر · تفاصيل اكثر · ممكن تفاصيل · ممكن تفاصيل اكتر · ممكن تفاصيل اكثر · عايز تفاصيل · عاوز تفاصيل · عايزه تفاصيل · التفاصيل · ايه التفاصيل');
export const consentClarification = (text: string) => exact(text, consentClarify)
  // «عايزه تفاصيل», «وبعدين يعني انا مش فاهمه الموضوع عايزه توضيح اكثر» (Dec 23): the same request in a sentence.
  || normalizeLoose(text).split(' ').length <= 14 && /(?:^| )(?:مش فاهم\S*|مفهمتش|مافهمتش|\S{0,2}توضيح\S*|\S?وضح\S*|\S?اشرح\S*|تفاصيل|فهمني|فهموني|\S?فهمك\S*|افهم)(?= |$)/u.test(normalizeLoose(text))
    && !/(?:^| )\S{0,3}(?:شغل|شغلانه|وظيفه|وظايف|مرتب|سعر|خصوصي|اشتراك|دفع|بكام|فلوس|شركه|خبره|انجليزي)\S*(?= |$)/u.test(normalizeLoose(text));
/** «ممكن تفاصيل اكتر»: more about whatever Sanad just sent. */
export const moreDetails = (text: string) => exact(text, moreDetailsWords);
export const privacyRequest = (text: string, atConsent: boolean) =>
  exact(text, privacy) || atConsent && (exact(text, consentDetails)
    // «عايز تفاصيل الخصوصية», «ايه الخصوصية دي»: the notice invites the question in words.
    || text.trim().length < 60 && /(?:^| )خصوصي[هت]\S?(?: |$)/u.test(normalizeLoose(text)) && yesNo(text) === null && !negativeMarker.test(text) && !/\d/u.test(normalizeDigits(text)));
/** «بياناتي بتروح فين», «مين هيشوف بياناتي», «يعني ايه سيرفرات خارجيه», «بتحللوا ايه»: what happens to their data (campaign 2026-12-23: the model said it is
 * never shared). «شغل تحليل بيانات» is a job, «اعدل بياناتي فين» an edit. */
export function dataQuestion(text: string): boolean {
  const value = normalizeLoose(text), says = (words: string): boolean => new RegExp(`(?:^| )(?:${words})(?: |$)`, 'u').test(value);
  const asks = /[?؟]/u.test(text) || says('و?(?:ايه|اي|ازاي|ليه|فين|مين|لمين|هل|حد|امتي|خايف\\S*|قلقان\\S*)') || /^(?:\S+ )?(?:هو|هي) /u.test(value);
  if (!asks || value.split(' ').length > 16 || yesNo(text) !== null) return false;
  if (says('مين (?:\\S+ ){0,2}(?:ب|ه)?ي(?:شوف|طلع علي)(?:ها|ه|هم)?(?! (?:لي|ليا|لنا))')) return true;
  if (says('(?:و|ب|لل)?(?:خصوصي[هت]\\S?|سيرفر\\S*|سرفر\\S*)')) return true;
  if (says('(?:و|ف)?(?:ب|ل)?(?:بياناتي|بيناتي|بيانتي|معلوماتي)')) return !says('[اه]?(?:عدل|غير|صحح|كتب|كمل|زود|ضيف|دخل|حط|سجل|شوف|بعت)(?:ها|لك|لكم|ت)?|تعديل|تغيير|غلط|ناقص\\S*|كامل\\S*|صح|مظبوط\\S*|وصل\\S*|شو?فت\\S*');
  if (says('\\S{0,3}(?:شغل|وظيفه|وظايف|وظائف|مدخل|ادخال|محلل|كورس|مجال|نتيجه)')) return false;
  return says('(?:بت|هت|ت)حلل\\S*|تحليل') || says('(?:ب|ل)?(?:ال)?(?:بيانات|داتا|معلومات)') && says('(?:ب|ه)?(?:ت|ي)(?:روح|شوف|تشاف|خزن|تخزن|حفظ|تحفظ|تباع|بيع|تسرب|شارك|ستخدم|عمل|تمسح)\\S*');
}
/** «ماتبعتوش ملفي لشركات», «موافق بس من غير ما تشاركوا رقمي مع شركات»: a no to the sharing only (consent-v5). It needs our act, their data and somebody
 * else in one sentence: «مش عايز شركات تأمين» and «محدش من الشركات بعتلي» are about the work. */
export function refusesSharing(text: string): boolean {
  // «موافق بس مش للشركات»: short for it, beside a yes. «مش شركات تأمين» is about the work.
  if (/^(?:(?:اه|ايوه|ايوا|نعم|ماشي|تمام|اوك|انا|موافق\S?|اوافق) )+(?:(?:و|بس|لكن) )?[وف]?(?:مش|بلاش|من غير|بدون) (?:اي |ل|لل)?(?:ال)?شركات(?: (?:خالص|نهاييا?|بره|خارجيه))*$/u.test(words(text)) && !/[?؟]/u.test(text)) return true;
  const value = normalizeLoose(text), says = (words: string): boolean => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u').test(value);
  // «موافق بس متبعتوش بياناتي للشركات، ينفع كده؟» asks whether we will, and is a no all the same.
  if (value.split(' ').length > 20 || /[?؟]/u.test(text) && !/^(?:اه|ايوه|ايوا|نعم|ماشي|تمام|اوك|انا موافق\S?|موافق\S?|اوافق) /u.test(words(text))) return false;
  return says('(?:و|ل|ب)?(?:ال)?(?:بياناتي|بيناتي|معلوماتي|ملفي|رقمي|سيرتي|اسمي|cv|سي في|ملف)|ملفي الشخصي')
    && says('(?:مع |الي |ل|لل|ال|لاي )?(?:شرك(?:ات|ه|تات)|طرف|اطراف|جه(?:ه|ات)|حد|موقع)(?: \\S+)?')
    && (says('(?:و|بس )?(?:م|ما ?)?(?:ت|حدش )\\S*(?:بعت|شارك|دو|دي|وري|عرض|نشر|وصل|طلع)\\S*ش')
      || says('(?:مش|مو) (?:عايز\\S*|عاوز\\S*|حابب|حابه|موافق\\S*)|بلاش|وقفو?|(?:من )?غير|بدون|لا|[وف]?اوع\\S{0,2}|ممنوع') && says('(?:ما )?(?:ان )?\\S{0,3}(?:بعت|شارك|مشارك|ادو|دو|عرض|نشر|وصل|روح|ظهر|رشح)\\S*'));
}
/** «مش عايز حد يحلل بياناتي» at the consent question is a no. «غيركم», «بس» and «لو» make it a condition: asked again instead. */
export function refusesAnalysis(text: string): boolean {
  const value = normalizeLoose(text);
  return value.split(' ').length <= 10 && !/[?؟]/u.test(text)
    && !/(?:^| )(?:غير\S*|الا|لو|بس|قبل|ليه|ايه|فاهم\S*|عارف\S*|شغل|وظيفه|وظايف|مجال|كورس|شرك\S*)(?: |$)/u.test(value)
    && (/(?:^| )(?:(?:مش|مو) (?:عايز\S*|عاوز\S*|عوز\S*|حابب|حابه|موافق\S*|هوافق)|بلاش)(?: \S+){0,2} (?:\S{0,3}حلل\S*|تحليل)(?: |$)|(?:^| )ما?ت?حلل\S*ش(?: |$)/u.test(value)
      || /(?:^| )(?:مش|مو) (?:عايز\S*|عاوز\S*|عوز\S*|حابب|حابه|موافق\S*|هوافق)(?: \S+){0,2} \S{0,2}(?:شوف|اخد|اخدو|خزن|ستخدم|شارك)\S* (?:بياناتي|بيناتي|معلوماتي)(?: |$)/u.test(value));
}
const freeQuestions = list('مجاني · مجانا · ببلاش · بفلوس · ده بفلوس · ده مجاني · دي بفلوس · الخدمة بفلوس · الخدمة دي بفلوس · الخدمة مجانية · الخدمة ببلاش · في فلوس · فيه فلوس · الفحص مجاني · الفحص بفلوس · هدفع حاجة · هدفع فلوس · هدفع فلوس ولا لا · في مقابل الخدمة · فيه مقابل · مقابل الخدمة · لازم ادفع · مجاني ولا بفلوس · ببلاش ولا بفلوس · بفلوس ولا ببلاش · بفلوس ولا مجاني · بفلوس ولا ايه · هل الخدمة مجانية · هل في رسوم · لازم اشترك · الاشتراك اجباري · هل لازم اشترك · free');
// Campaign 2026-12-22: «ترجم بالعربي» / «مش بالانجليزي ياريت عربي» about the job list.
export function translationRequest(text: string): boolean {
  const value = normalizeLoose(text);
  const asks = /(?:^| )(?:ترجم|ترجمه|ترجملي|ترجمها|ترجمهم)(?: |$)/u.test(value)
    || (/(?:^| )(?:بالعربي|عربي)(?: |$)/u.test(value) && /(?:^| )(?:بالانجليزي|انجليزي|انجلش|english)(?: |$)/u.test(value));
  return value.split(' ').length <= 8 && asks && !/(?:^| )(?:ال)?(?:cv|سيره|سي ?في)(?: |$)/u.test(value);
}
// Campaign 2026-12-22: «يعني ايه تحلل بياناتي ؟» asks what the consent means.
/** «ابعت موافق على اى», «موافق لايه يا فندم» ask what the yes is for. «موافق على أي شغل» does not. */
export const agreesToWhat = (text: string): boolean => /(?:^| )(?:ا?وافق|موافق\S?)(?: يعني)? (?:(?:(?:علي|ع|ل) ?)?(?:ايه|ايش)|(?:علي|ع|ل) ?اي|ليه)(?: (?:بالظبط|يعني|طيب|بقي|كده|ده|دي|اصلا|معلش|حضرتك|شكرا))*$/u
  .test(words(text));
/** The words alone: no marks, no polite ones. */
const words = (text: string): string => normalizeLoose(text).replace(/[^\p{L}\p{N} ]/gu, ' ').replace(yesWrap, ' ').replace(/(?:^| )يا \S+/gu, ' ').replace(/\s+/gu, ' ').trim();
export function analysisQuestion(text: string): boolean {
  const value = normalizeLoose(text);
  return value.split(' ').length <= 8 && /(?:^| )(?:تحلل|تحليل|يحلل|بتحلل|هتحلل|تحللوا)(?: |$)/u.test(value)
    && /(?:^| )(?:يعني|ايه|ازاي|ليه|ازاى)(?: |$)|[?؟]/u.test(text.trim() + ' ' + value) && !yesNo(text);
}
// «معلش فى اى رسوم هتتقدم» (campaign 2026-12-22): a short «is there a fee» question with words around it.
const feeAsk = /^(?:(?:معلش|طب|طيب|بس|هو|هي|يعني|ممكن اعرف|عايز اعرف|سؤال) )*(?:هل )?(?:في|فيه|اي)(?: اي)? (?:رسوم|مصاريف)(?: |$)|(?:^| )(?:في|فيه) اي (?:رسوم|مصاريف)(?: |$)/u;
/** «بدون دفع اشتراك» (campaign 2026-12-22) names the subscription to refuse it, never to buy it. */
export const withoutSubscription = (text: string): boolean =>
  /(?:^| )و?(?:بدون|من غير|بلا) (?:(?:دفع|اي|رسوم) )*(?:ال)?اشتراك(?: |$)/u.test(normalizeLoose(text));
export const freeServiceQuestion = (text: string) => freeQuestions.includes(exactText(text).replace(/^(?:هو|هي|هل) /u, ''))
  || exact(text, freeQuestions)
  || (withoutSubscription(text) && normalizeLoose(text).split(' ').length <= 5)
  // «هي خدمة بمقابل», «يعني ايه مجانا», «ده مجانا».
  || normalizeLoose(text).split(' ').length <= 6 && /(?:^| )(?:ده|دا|دي|هي|هو|يعني|خدمه|كل|كله|تاني)(?: |$)/u.test(normalizeLoose(text)) && /(?:^| )(?:مجان\S{0,2}|ببلاش|بمقابل|برسوم|بفلوس)(?: |$)/u.test(normalizeLoose(text)) && !/(?:^| )(?:مش|لا|عايز\S*|عاوز\S*)(?: |$)/u.test(normalizeLoose(text))
  || (normalizeLoose(text).split(' ').length <= 8 && feeAsk.test(normalizeLoose(text))
    && /[?؟]|(?:^| )(?:هل|اي)(?: |$)/u.test(normalizeLoose(text) + ' ' + text.trim())
    && !/(?:^| )(?:التقديم|للتقديم|الوظيفه|وظيفه|الشركه|انتقالات|مواصلات)(?: |$)/u.test(normalizeLoose(text)));
const declinesSubscription = list('مش عايز اشترك · مش عاوز اشترك · مش عايزه اشترك · مش عاوزه اشترك · مش هشترك · مش حابب اشترك');
export const declinesPaidPlan = (text: string) => exact(text, declinesSubscription);
const notNow = list('مش دلوقتي · هشوف · هشوف كده · هشوف الاول · هشوف وارد عليك · هشوف وارد عليكم · هشوف واقولك · هشوف واقولكم · هشوف وارجعلك · هشوف وارجعلكم · هشوف ظروفي · هفكر · هفكر وارجعلك · مش مهتم · مش مهتمه · لا شكرا · لا شكر · مش عوزه شكرا · مش عايز شكرا · مش عايزه شكرا · مش عاوز شكرا · مش عاوزه شكرا · خلاص شكرا · شكرا معنديش تاني · معنديش تاني شكرا · شكرا مش محتاج · شكرا مش محتاجه · هقرر · هقرر وارجعلك · هقرر وارجعلكم · هقرر وهرجعلكم · هفكر وهرجعلكم · هفكر وارد عليك · هفكر وارجعلكم');
export const declinesOffer = (text: string) => declinesPaidPlan(text) || leaves(text) || exact(text, notNow) || yesNo(text) === 'no';
const leaving = list('مش عايز · مش عايزه · مش عاوز · مش عاوزه · مش عوزه · لا مش عايز · لا مش عايزه · لا مش عاوز · لا مش عاوزه · لا خلاص · لا خلاص شكرا · خلاص لا · خلاص مش عايز · خلاص مش عايزه · خلاص مش عاوز · خلاص مش عاوزه · مش عايز خلاص · مش عايزه خلاص · مش عاوز خلاص · مش عاوزه خلاص · بلاش · لا بلاش · بلاش خلاص · خلاص بلاش · مش هوافق · لا مش هوافق · مش هكمل · لا مش هكمل · خلاص مش هكمل · مش عايز اكمل · مش عايزه اكمل · مش عاوز اكمل · مش عاوزه اكمل · مش حابب اكمل · مش حابه اكمل · مش عايز حاجه · مش عايزه حاجه · مش عاوز حاجه · مش عاوزه حاجه · مش محتاج · مش محتاجه · لا مش محتاج · لا مش محتاجه · خلاص مش محتاج · خلاص مش محتاجه · انسي · خلاص انسي');
/** «لا مش موافق طبعا», «مش موافق على بيانات», «لا تمام شكرا»: a no in a sentence. «مش موافق على المبيعات» is about a job; the caller checks. */
/** «مش موافق إنه يعمل بالذكاء الاصطناعي»: about the review itself, whatever else the words name. */
export const refusesTheTool = (text: string): boolean => refusesInWords(text) && ourUseOfIt.test(ownWork(normalizeLoose(text)))
  // «بلاش تكتب استخدام اودو», «بلاش تحليل بيانات دي مش مهارتي»: a line of the card.
  && !/(?:^| )(?:[تن]?كتب\S*|\S?حط\S*|\S{0,2}ضيف\S*|مهار\S*|خبرتي|اودو|odoo|excel|اكسل|sap|erp|برنامج\S*|برامج|دي مش|ده مش|دا مش)(?: |$)/u.test(normalizeLoose(text));
/** What we do with their data, named: the review, the model, «بياناتي». «مش موافق على البيانات دي» under the card is about what it says. */
const ourUseOfIt = /(?:^| )\S{0,3}(?:ذكا|تحليل|حلل|خصوصي|استخدام|ستخدم|تخزين|خزن|مشارك|سيرفر)\S*(?= |$)|(?:^| )\S{0,2}(?:بياناتي|معلوماتي)(?= |$)|(?:^| )(?:ا?دخل|اقول|اكتب|ابعت|ادي) (?:اي )?(?:بيانات|معلومات)(?= |$)/u;
const ownWork = (value: string): string => value.replace(/(?:^| )(?:ادخال|مدخل|مدخله|محلل|محلله|شغل|وظيفه|مجال) (?:بيانات|تحليل|ادخال بيانات|تحليل بيانات)(?= |$)/gu, ' ');
const endsThere = '(?: (?:خالص|طبعا|ابدا|نهاييا?|شكرا|خلاص|حضرتك|يا فندم|معلش|عليها|عليه|كده|يا \\S+|دلوقتي|دلوقت|حاليا|علي (?:كده|كدا|ده|دا|دي|كلام ده|كلام دا|كلام|شروط(?: دي)?|حاجه زي (?:كده|كدا|دي|دا|ده)|اي حاجه)))*$';
const plainNo = new RegExp(`^(?:(?:لا|لاء|انا|خلاص|بصراحه|فقلت|قولت|قلت) )*(?:(?:مش|مو|غير) (?:موافق|موافقه|هوافق)|بلاش(?: (?:ن?ا?كمل|ا?تعب)\\S*(?: \\S+){0,3})?)${endsThere}`, 'u');
export const refusesInWords = (text: string): boolean => { const value = normalizeLoose(text); return !/[?؟]/u.test(text) && value.split(' ').length <= 16
  && !/(?:^| )(?:بس|لكن|غير|الا|لو|ليه|شغل|وظيفه|وظايف|مرتب|مكان)(?: |$)/u.test(value)
  && /^(?:(?:لا|لاء|انا|خلاص|بصراحه|فقلت|قولت|قلت) )*(?:(?:مش|مو|غير) (?:موافق|موافقه|هوافق)(?: |$)|(?:لا|لاء)(?: (?:تمام|معلش|خلاص|طبعا|شكرا|حضرتك|يا فندم))*$|بلاش(?: |$)|مش (?:عايز|عايزه|عاوز|عاوزه) (?:ا?دخل|اقول|اكتب|ابعت|ادي) (?:اي )?(?:بيانات|بياناتي|معلومات)(?: |$))/u.test(value)
  // «بلاش بعيد», «مش موافق على العنوان»: about the job. A no to us ends there, or names what we do with the data.
  && (/^(?:(?:انا|خلاص|بصراحه|فقلت|قولت|قلت) )*(?:لا|لاء)(?: (?:تمام|معلش|خلاص|طبعا|شكرا|حضرتك|يا فندم))*$/u.test(value) || plainNo.test(value) || ourUseOfIt.test(ownWork(value)) || /(?:^| )(?:مش|غير) (?:موافق|موافقه|هوافق) (?:\S+ ){0,2}(?:بيانات|معلومات)(?= |$)/u.test(ownWork(value))); };
/** They stop here: «لا خلاص», «بلاش», «مش عايز أكمل». */
export const leaves = (text: string): boolean => !/[?؟]/u.test(text) && exact(text, leaving);
/** «لا خلاص», «مفيش تاني» after «ابعت باقي الصفحات»: that was all of it. */
export const nothingMore = (text: string): boolean => exact(text, list('لا خلاص · خلاص لا · لا خلاص شكرا · لا خلاص كده · لا مفيش · لا مفيش تاني · مفيش تاني · مفيش حاجه تاني'));
/** «هرجع اسال ابنى وارد عليكم»: they will write again; nothing is asked of them now. */
export const comesLater = (text: string): boolean => {
  const value = normalizeLoose(text);
  return !/[?؟]/u.test(text) && value.split(' ').length <= 10 && /(?:^| )(?:و|ف)?(?:ه?ارد عليك\S*|هرد عليك\S*|ه?ارجعلك\S*|هرجعلك\S*|ارجع لكم|هرجع لكم|هكلمك\S* (?:تاني|بعدين|بكره)|هبعتلك\S* بعدين|هكمل بعدين|هكمل معاك\S* بعدين)(?: |$)/u.test(value) && !/(?:^| )(?:مش|ليه|امتي|لو|ازاي|ازي|فين|كام|بكام|ايه|هل)(?: |$)|(?:^| )و?[هحان]{0,2}(?:حول|شترك|سدد|دفع)\S{0,4}(?= |$)/u.test(value);
};
/** «لقيت شغل الحمد لله», said to us and nothing more. */
export const foundWork = (text: string): boolean => !/[?؟]/u.test(text)
  && /^(?:(?:لا|شكرا|خلاص|انا|حمد|الحمد|لله|والله|تمام|معلش|متشكر|متشكره) )*(?:لقيت|لاقيت|استلمت|اتعينت|جالي)(?: (?:شغل|شغلانه|وظيفه|عمل|فرصه))?(?: (?:خلاص|حمد|الحمد|والحمد|لله|جديد|جديده|كويس|كويسه|و?شكرا|ليكم|لحضرتك|لحضراتكم|تاني|تانيه|من يومين|امبارح|النهارده))*$/u.test(normalizeLoose(text)) && foundJob(text);
const costConcerns = list('معيش فلوس · ممعيش فلوس · معاياش فلوس · مش معايا فلوس · معنديش فلوس · الفلوس مش متوفرة · المبلغ مش متوفر · المبلغ كبير عليا · غالي · غالي جدا · السعر غالي · الاشتراك غالي · مش قادر ادفع · مش هقدر ادفع · غالي عليا · للاسف مش متوفر');
export const budgetObjection = (text: string) => costConcerns.includes(exactText(text).replace(/^(?:لا |للاسف )+/u, '')) || exact(text, costConcerns);
const beginner = list('معنديش خبرة · ما عنديش خبرة · بدون خبرة · من غير خبرة · اول مرة اشتغل · اول مرة هشتغل · لسه متخرج · حديث التخرج · فريش');
export const firstJob = (text: string) => beginner.includes(exactText(text).replace(/ (?:للاسف|لاسف)$/u, ''));
const fromHome = list('من البيت · من المنزل · عن بعد · اون لاين · اونلاين · أونلاين · online · remote · remotely · work from home · في البيت · وانا في البيت');
// «قريب من البيت» asks for a job near home, and «مش من البيت» rules home work out (campaign 2026-12-22).
const nearHome = /(?:^| )(?:قريب|قريبه|قريبا|اقرب|جنب|مش بعيد|مش)(?: (?:شويه|ليا|مني|اوي|حاجه))?(?: (?:من|عن))? (?:ال)?(?:بيت|بيتي|بيتنا|منزل|منزلي)(?= |$)/gu;
export const homeJob = (text: string) => phrase(normalizeLoose(text).replace(nearHome, ' '), fromHome) && !/(?:^| )مش من البيت(?: |$)/u.test(normalizeLoose(text));
export const serviceQuestion = (text: string) => exact(text, list('الشغل عباره عن اي · الشغل عباره عن ايه · ممكن تفاصيل الشغل · ممكن اعرف اكتر عن الشركة · اشترك في ايه · ايه هي خدمة سند · سند بيعمل ايه'));
export const cvServiceQuestion = (text: string) => text.length < 180 && /(?:هتعملولي|هاتعملولي|هتعملوا لي|هتعملي|هتجهزلي|هتكتبلي)/u.test(normalizeLoose(text))
  && /(?:^| )(?:cv|سيره ذاتيه)(?: |$)/u.test(normalizeLoose(text));
const phrase = (text: string, entries: readonly string[]): boolean => {
  const padded = ` ${normalizeLoose(text)} `;
  return entries.some((entry) => padded.includes(` ${entry} `));
};

const nextSteps = list('ايه اللي هيحصل · ايه الي هيحصل · هيحصل ايه · اعمل ايه · المفروض اعمل ايه · مساعدة · ساعدني · تساعدني · مش فاهم · مش فاهمه · وضحلي · وبعدين · بعد كده ايه · دلوقتي ايه · ازاي بيشتغل · الخطوة الجاية · ايه الخطوة الجاية · what happens now · what now · next step · help · المرتب كام · في شغل · الوظايف امتي · هتبعت امتي · فين الوظايف · اتقدمتلي علي ايه · ضمان شغل · هشتغل امتي · salary · when will you send jobs');
export const nextStepsRequest = (text: string): boolean => text.trim().length < 160
  && !looksLikeJobPost(text) && phrase(text, nextSteps);
export const jobsQuestion = (text: string): boolean => text.trim().length < 160 && phrase(text,
  list('المرتب كام · في شغل · الوظايف امتي · هتبعت امتي · فين الوظايف · اتقدمتلي علي ايه · ضمان شغل · هشتغل امتي · salary · when will you send jobs'));
const greetings = list('السلام عليكم ورحمه الله وبركاته · السلام عليكم ورحمه الله · سلام عليكم ورحمه الله وبركاته · سلام عليكم ورحمه الله · وعليكم السلام ورحمه الله وبركاته · وعليكم السلام ورحمه الله · صباح النور · مساء النور · السلام عليكم · وعليكم السلام · سلام عليكم · ازيك · ازيكم · صباح الخير · مساء الخير · اهلا · اهلين · هالو · hello · hi · hey');
export const isGreeting = (text: string): boolean => exact(text, greetings);
/** «إن شاء الله», «منتظر»: nothing was asked and nothing is unclear. */
const waiting = list('ان شاء الله · باذن الله · ان شاء الله خير · ان شاء الله وشكرا · منتظر · منتظره · منتظرك · منتظركم · منتظر الرد · منتظره الرد · في انتظارك · في انتظاركم · في انتظار الرد · انا في الانتظار · في الانتظار · انا منتظر · انا منتظره · مستني · مستنيه · مستنيك · مستنيكم · صح كده · كده تمام · تمام حضرتك · تمام يا فندم');
export const waits = (text: string): boolean => exact(text, waiting);
const vague = list('مش عارف · معرفش · مش واضح · مش فاهم المطلوب · اكتب ايه · ها · ممم · كلام عشوائي');
const vagueCorrections = list('خليه أحسن شوية · خليه أحسن · Make it more professional · Make it better');
export const isVagueCorrection = (text: string): boolean => exact(text, vagueCorrections);
export const isVague = (text: string): boolean => exact(text, vague) || isVagueCorrection(text) || !normalizeLoose(text);
export function inventCvDetails(text: string): boolean {
  if (text.length >= 500) return false;
  // «متخترعش ... من عندك» constrains a real edit. Keep the original message for extraction.
  const request = normalizeLoose(text).replace(/(?:^| )و?(?:ما? ?تخترعش|لا تخترع)(?: [^]*?من عندك)?(?= |$)/gu, ' ');
  return /(?:خبرات|خبره|شهادات|experience|certifications?|credentials?)/iu.test(request)
    && /(?:من عندك|اخترع|الفلي|invent|make up|fabricate)/iu.test(request);
}
export function dutyChoice(text: string, choices: DutyChoice[]): string | undefined {
  const number = normalizeDigits(text.trim());
  if (/^[1-9]\d*$/u.test(number)) return choices[Number(number) - 1]?.id;
  const name = normalizeLoose(text);
  const matches = choices.filter(c => name && c.company && normalizeLoose(c.company) === name);
  return matches.length === 1 ? matches[0].id : undefined;
}
/** An attempted but malformed email («name@example,com», «name @gmail.com»): worth a specific hint, never a silent fix. */
export function malformedEmail(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 200 || /[^\s@]+@[^\s@,،]+\.[a-z]{2,}(?![^\s,،])/iu.test(t)) return false;
  return t.includes('@') || /(?:gmail|yahoo|hotmail|outlook|icloud)/iu.test(t) || /[,،]\s*com\b/iu.test(t);
}
const complaints = list('انتو نصابين · الخدمه وحشه · انا زعلان · في مشكله');
/** «هو انتو مين اصلا؟ ده نصب ولا ايه» (live test Dec 21) — answered with who Sanad is, never a menu. */
const trust = list('انت مين · انتي مين · حضرتك مين · مين حضرتك · مين معايا · مين بيكلمني · انتو مكتب · انتوا مكتب · انتم مكتب · ده مكتب · انتو مين · انتوا مين · انتم مين · مين انتو · مين انتوا · مين انتم · ده نصب · دا نصب · دي نصبه · نصب ولا · نصابين'
  + ' · حراميه · ده حقيقي · دا حقيقي · انتو حقيقيين · موثوق · موثوقين · مضمون · مضمونين · ازاي اثق · اثق فيكم · هتنصبوا · هتنصب · نصب عليا · شركه حقيقيه · شركه بجد · scam · fake');
export const trustQuestion = (text: string): boolean => text.trim().length < 120 && !looksLikeJobPost(text) && phrase(text, trust);
/** «ايه يضمنلي ان بعد ما ادفع هتكمل تدورلي علي شغل»: whether we do the paid work, which we do. A no to being hired reads there as a no to that (a customer who had
 * just chosen the week went silent, 2026-12-25). A guarantee of their own result («ضمان اني هشتغل») is not this. */
const ASKS_OUR_WORK = /(?:^| )\S{0,4}(?:ضمن|ضمان)\S* (?:(?!اني |[هح]?ا?(?:شتغل|تعين|تقبل|توظف|لاقي)(?: |$))\S+ ){0,7}?(?:\S{0,3}(?:كمل|تابع)|[هب]?ت(?:دور|بعت|بحث))\S*(?= |$)/u;
/** «بتضمنولي شغل؟», «في ضمان للتعيين؟». «اضمن حقي ازاي» fears a fraud and «شغل ضمان جودة» is a job. */
export function asksHiringGuarantee(text: string): boolean {
  const value = normalizeLoose(text), says = (words: string): boolean => new RegExp(`(?:^| )(?:${words})(?: |$)`, 'u').test(value);
  if (text.trim().length >= 120 || looksLikeJobPost(text) || says('\\S{0,3}(?:جوده|اجتماعي|تامين\\S*|حقي|فلوس\\S*|استرداد|استرجاع)|عارف\\S*|فاهم\\S*')) return false;
  if (ASKS_OUR_WORK.test(value)) return false;
  if (!says('(?:ال|ب|ل|لل|بال)?(?:شغل|شغلانه|وظيفه|تعيين|توظيف)|[اهي]شتغل|(?:ا|ه|هات)?ت(?:عين|قبل|وظف)|اني (?:ات|هت)\\S+')) return false;
  if (says('(?:و|ف)?[به]?[اتني]ضمن\\S*')) return true;
  if (!says('(?:و|ب)?(?:ضمان|ضمانات|مضمون|مضمونه)')) return false;
  return /[?؟]/u.test(text) || says('(?:في|فيه|ايه|اي|هل|هو|هي|فين) (?:\\S+ ){0,2}(?:ضمان|ضمانات|مضمون|مضمونه)|(?:عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه) ضمان') || /^(?:ضمان \S+|(?:شغل|وظيفه|تعيين) مضمون\S*)$/u.test(value);
}
/** «الوظايف دي بعيدة», «مش عاجبني»: about the jobs they saw. «عايز شغل مش بعيد» asks for others. */
export const jobsComplaint = (text: string): boolean => {
  const value = ` ${normalizeLoose(text)} `;
  return /(?<!(?:مش|يكون|تكون|ميكونش|متكونش|غير) )(?<=\s\S{0,2})بعيد|مش (?:مناسب|عاجب|حلو|كويس|نافع)|وحش|زفت/u.test(value) && !/ (?:عايز|عاوز|محتاج|نفسي|ابحث|دور|شوف|هات)\S* /u.test(value);
};
export const complaintRequest = (text: string): boolean => text.trim().length < 160 && phrase(text, complaints);

const paidClaims = list('دفعت · حولت · حولتلكم · بعت الفلوس · بعتت الفلوس · انا دفعت · انا حولت · تم التحويل');
/** Past-tense "I paid/transferred", with optional object suffixes and و/ف. */
const paidVerbRe = /^(?:و|ف)?(?:دفعت|حولت|سددت)(?:ها|ه|هم|لكم|لك|ليكم)?$/u;
/** "Sent" only counts as payment next to a money word ("بعت الفلوس"), never alone ("بعت الـ CV"). */
const sentVerbRe = /^(?:و|ف)?(?:بعت|بعتت|ارسلت|رسلت)(?:ها|ه|هم|لكم|لك|ليكم)?$/u;
const moneyWords = new Set(list('فلوس · مبلغ · اشتراك · قيمه · تحويل · دفع · جنيه · ج · egp · le'));
const paymentFillers = new Set([...moneyWords, ...list(
  'تم · خلصت · علي · ع · عن · طريق · ب · انستاباي · انستا · باي · instapay · insta · pay · فودافون · كاش · vodafone · cash · '
  + 'فوري · بنك · بنكي · حساب · حسابكم · حسابك · رقم · دلوقتي · حالا · الحين · خلاص · تمام · يا · فندم · انا · لكم · ليكم · '
  + 'ليك · لك · من · شويه · بس · اهو · كده · حاضر · و · والحمد · الحمد · لله')]);
/** «رقم العملية 1234» names the transfer, not its sum. */
const TRANSFER_REFERENCE = /(?<!\p{L})[وب]?(?:رقم|كود|مرجع|العملي[ةه]|عملي[ةه]|ref\p{L}*|id)[\s:#-]*(?:(?:ال)?(?:عملي[ةه]|مرجع|تحويل|معامل[ةه])[\s:#-]*)?\d+/giu;
/** A bounded payment statement: a past pay verb (or "sent" + money, or "تم/خلصت" + transfer) and only
 * payment words around it. Questions, negations («مش حولت»), futures («هحول») and conditionals fail. */
export const paymentClaim = (text: string): boolean => {
  if (text.trim().length >= 80 || negativeMarker.test(text) || /[?؟]/u.test(text)) return false;
  if (exact(text, paidClaims)) return true;
  const tokens = normalizeLoose(normalizeDigits(text).replace(TRANSFER_REFERENCE, ' ').replace(/(?<=\d)(?=(?:جنيه|جنية|ج|egp|le)(?!\p{L}))/giu, ' ').replace(/لو\s*سمحت|من\s*فضلك/gu, ' ')).split(' ').filter(Boolean)
    .map(t => t.replace(/^(?:و|ف|ب)(?=(?:فلوس|مبلغ|تحويل|انستاباي|فودافون|كاش|بنك)$)/u, ''));
  if (!tokens.length || tokens.length > 12) return false;
  const money = tokens.some(t => moneyWords.has(t));
  const verb = tokens.some(t => paidVerbRe.test(t)) || (money && tokens.some(t => sentVerbRe.test(t)))
    || (tokens.some(t => t === 'تم' || t === 'خلصت') && tokens.some(t => t === 'تحويل' || t === 'دفع'));
  return verb && tokens.every(t => paidVerbRe.test(t) || sentVerbRe.test(t) || paymentFillers.has(t) || /^\p{N}+$/u.test(t));
};
/** Once the payment details are out, a past «حولت» is about our money whatever else the message says («حولت من محل», «دفعت امبارح ومحدش فعل الاشتراك»), and a
 * bare «تم» or «بعت» answers them too. Not a no, a condition, another payee, an old payment or a change of field. */
export function claimsPaid(text: string): boolean {
  if (text.length >= 300 || negativeMarker.test(text) || looksLikeJobPost(text)) return false;
  const tokens = normalizeLoose(normalizeDigits(text).replace(/لو\s*سمحت\S*/gu, ' ')).split(' ').filter(t => t && t !== 'انا');
  if (tokens.length <= 10 && tokens.some(t => doneVerbRe.test(t)) && tokens.every(t => doneVerbRe.test(t) || paymentFillers.has(t) || receiptTalk.has(t) || /^\p{N}+$/u.test(t))) return true;
  if (/(?:^| )(?:لمكتب(?! سند)|لمكاتب|مكاتب|لشركات|لناس)(?: |$)|(?:^| )(?:و|ف)?(?:م|ما|ما )(?:دفعت|حولت|سددت)(?:ها|ه|و)?ش(?: |$)/u.test(tokens.join(' '))) return false;
  return tokens.some((token, at) => {
    const [back, before] = [tokens[at - 2] ?? '', tokens[at - 1] ?? ''], rest = tokens.slice(at + 1).join(' ');
    // «بعت الفلوس ومحدش رد»: what was sent is money. «بعت» alone also means «sold».
    const sentMoney = sentVerbRe.test(token) && /^(?:(?:ليكم|لكم|لكو|لكوا|ليك|لك|لحضرتك|لحضراتكم|خلاص|كل|دلوقتي|دلوقت|حالا|لسه|اهو|امبارح|انهارده|النهارده) ){0,3}(?:فلوس|مبلغ|تحويل|اشتراك|قيمه)(?: |$)/u.test(rest);
    if (!sentMoney && !paidLooseRe.test(token) && !(/^(?:دافع|محول)(?:ه|ها)?$/u.test(token) && (text.includes('أنا') || text.includes('انا') || /^(?:من|ليكم|لكم|خلاص|مبلغ|فلوس|امبارح)(?: |$)/u.test(rest)))) return false;
    if (/^(?:و|ف)?(?:مش|مو|لو|اذا|هكون|هبقي|اكون|ابقي)$/u.test(before) || before === 'ما' && !/^(?:بعد|ساعه|يوم|وقت|ساعت)$/u.test(back) || /^(?:و|ف)?(?:مش|لو|اذا)$/u.test(back) && /^(?:عارف\S*|متاكد\S*|فاكر\S*|كنت|كان)$/u.test(before)) return false;
    return !/^(?:كام|(?:19|20)\d\d|(?:من |الي |في |ل)?(?:مجال\S*|تخصص\S*|كليه|كليتي|جامعه|قسم|شغل|وظيفه|كارير)|(?:\S+ )?(?:ايجار|كورس\S*|دراسه|مدرسه|مصاريف))(?: |$)/u.test(rest);
  });
}
/** Before any payment details went out: «دفعت 250 ومحدش رد», «سددت الاشتراك», «تم الدفع» are money somebody has to look for. «سددت فواتير الموردين» and «حولت
 * فلوس للموردين» are an accountant's work, and «نصاب قالي ادفع ودفعت» was paid to somebody else (second reader, 2026-12-23). `picture` = under a screenshot,
 * where «حولت من محل» needs no other word about us. */
export function paidUs(text: string, picture = false): boolean {
  if (text.length >= 200 || negativeMarker.test(text) || looksLikeJobPost(text)) return false;
  if (paymentClaim(text)) return true;
  const value = normalizeLoose(normalizeDigits(text)), waits = /(?:^| )(?:و|ف)?(?:محدش|ماحدش|مفيش (?:حد|رد)|مردتوش|مردتش|ماردتوش|مجاليش|مجليش|موصلنيش|ماوصلنيش|مبعتوش|مبعتليش|مش بت?رد\S*)(?= |$)/u.test(value);
  const near = /(?:^| )(?:و|ف|ب)?(?:عندكم|عندكو|معاكم|معاكو|منكم|منكو)(?= |$)/u.test(value);
  const ours = /(?:^| )(?:و|ف|ل|ب)?(?:اشتراك(?:ي|كم)?|سند|cveeez|سيفيز|ليكم|لكم|ليكو|لكو)(?= |$)|(?:^| )(?:و|ف)?(?:دفعت|حولت|سددت|بعت|بعتت)(?:لكم|لكو|لكوا|هالكم|هالكو)(?= |$)/u.test(value);
  if (asksIfPaid(text) || /[?؟]/u.test(text) && !waits) return false;
  // Their work, or another payee.
  if (!ours && /(?:^| )(?:و|ف|ب|ل|لل|ال)?(?:مرتب\S*|مورد\S*|عمال|عامل\S*|موظف\S*|تامين\S*|ضرا[يئ]ب|ضريب\S*|شيك\S*|فاتوره|فواتير|حساب\S*|تارجت|فرع|فروع|عملا|عميل|محاسب\S*|مدير\S*|مبيعات|شهاد\S*|كورس\S*|خبره|خبرتي|كليه|كليتي|جامعه|تخصص\S*|مجال\S*|قسم|شغل|وظيفه|واحد|واحده|نصاب\S*|مكتب|شركه|شركات|موقع|صفحه|جروب|ناس|غيركم|قبل)(?= |$)/u.test(value)) return false;
  if (!ours && !near && !waits && !picture && !/(?:^| )(?:علي |ع )?(?:محفظه|محفظتكم|رقمكم|رقم بتاعكم)(?= |$)/u.test(value)) return false;
  return value.split(' ').some((token, at, all) => {
    if (/^(?:و|ف)?(?:مش|مو|لو|اذا|هكون|هبقي|اكون|ابقي)$/u.test(all[at - 1] ?? '')) return false;
    return paidLooseRe.test(token) || /^(?:دافع|محول)(?:ه|ها)?$/u.test(token)
      || /^(?:و|ف)?(?:بعت|بعتت|ارسلت)(?:ها|لكم|لكو|لكوا|هالكم|هالكو)?$/u.test(token) && /^(?:(?:ليكم|لكم|ليكو|لكو|ليك|لك) )?(?:فلوس|مبلغ|\d{3,4})(?: |$)/u.test(all.slice(at + 1).join(' '));
  });
}
const paidLooseRe = /^(?:و|ف)?(?:دفعت|حولت|سددت)(?:ها|ه|هم|لكم|لكو|لكوا|لك|ليكم|هالكم|هالك|كم)?$/u;
const doneVerbRe = /^(?:و|ف)?(?:تم|خلصت|عملت|عملته|اتحول|اتحولت|اتبعت|اتبعتت|اتدفع|وصلكم|وصلتكم|وصلك|(?:بعت|بعتت|ارسلت|رسلت)(?:ها|ه|هم|لكم|لكو|لكوا|لك|ليكم|هالكم|هالك|هولك|هولكم)?)$/u;
const receiptTalk = new Set(list('ايصال · وصل · صوره · سكرين · اسكرين · سكرينه · شوت · لقطه · عمليه · ايداع · سداد · ارسال · ده · دي · دا · هو · هي · اهو · اهي · ايوه · ايوا · اه · نعم · والله · العظيم · حضرتك · لحضرتك · باشا · استاذ · طيب · طب'
  + ' · اللي · فوق · هنا · بتاع · بتاعت · بتاعي · كان · كانت · امبارح · النهارده · انهارده · بليل · بالليل · الصبح · ساعه · ساعتين · دقيقه · دقايق · يوم · يومين · بدري · اول · لسه · ابعت · ابعته · ابعتها · فين · الحمدلله'));
/** «ده الايصال», «صوره التحويل», «ابعت الايصال فين». `expected` = we are waiting for it: «الصورة» or «التحويل» alone is enough. */
export function namesReceipt(text: string, expected = false): boolean {
  const tokens = normalizeLoose(normalizeDigits(text)).split(' ').filter(Boolean), has = (words: RegExp): boolean => tokens.some(t => words.test(t));
  if (tokens.length > 8 || negativeMarker.test(text) || !tokens.every(t => receiptTalk.has(t) || moneyWords.has(t) || doneVerbRe.test(t) || /^\p{N}+$/u.test(t) || ['يا', 'فندم', 'انا', 'من', 'علي', 'ب'].includes(t))) return false;
  const picture = has(/^(?:صوره|وصل|سكرين|اسكرين|سكرينه|لقطه)$/u), transfer = has(/^(?:تحويل|دفع|عمليه|ايداع)$/u);
  return has(/^ايصال$/u) || (expected ? picture || transfer && !has(/^(?:ابعت\S*|فين)$/u) : picture && transfer);
}
/** «ده CV», «دي وظيفة»: the other answer to «هو إيصال تحويل، ولا CV أو إعلان وظيفة؟». */
export const namesFile = (text: string): boolean => {
  const tokens = normalizeLoose(text).split(' ').filter(Boolean);
  return tokens.length <= 6 && tokens.some(t => ['cv', 'سيره', 'سيرتي', 'وظيفه', 'اعلان'].includes(t)) && tokens.every(t => fileTalk.has(t));
};
const fileTalk = new Set(list('cv · سيره · ذاتيه · سيرتي · الذاتيه · وظيفه · اعلان · شغل · صوره · ملف · ده · دي · دا · هو · هي · لا · لاء · اه · ايوه · انا · بتاع · بتاعي · بتاعتي · عن · جديد · يا · فندم · باشا'));
/** «مفيش ايصال», «الايصال ضاع»: paid, and nothing to show for it. */
export function noReceipt(text: string): boolean {
  const value = normalizeLoose(text), proof = '(?:ايصال|وصل|سكرين\\S*|اسكرين\\S*|صوره|اثبات)';
  return text.length < 160 && !/(?:^| )(?:لو|شخصي\S*|اعلان|وظيفه|وظايف|لازم|منكم)(?: |$)/u.test(value)
    && new RegExp(`(?:^| )و?(?:ما?(?:فيش|عنديش|عيش|معيش|عاييش|جاش|جاليش|طلعش|طلعليش|لقتش|لقيتش|خدتش|اخدتش|صورتش|دانيش|ادانيش|دونيش)|مش (?:معايا|معاي|لاقي|لاقيه|عندي|طالع|طالعلي|راضي يطلع)) (?:\\S+ )?${proof}(?: |$)|(?:^| )${proof} (?:\\S+ )?(?:ضاع\\S*|اتمسح\\S*|مش (?:معايا|موجود\\S*|عندي|لاقي\\S*)|ما?جاش|ما?طلعش)(?: |$)`, 'u').test(value);
}

const jobPostWords = list('مطلوب · وظيفه · وظائف · فرصه عمل · فرصه شغل · للتقديم · التقديم · ارسال السيره الذاتيه · ابعت cv · ارسل cv · hiring · we are hiring · vacancy · job opening · required · requirements · apply · send your cv · send cv · المتطلبات · الشروط');
export function looksLikeJobPost(text: string): boolean {
  if (text.trim().length < 80) return false;
  const contact = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\b(?:https?:\/\/|www\.)\S+/i.test(text);
  return Number(contact) + Number(phrase(text, jobPostWords)) + Number(classifyRole(text) !== null) >= 2;
}

/** «وظيفه لسيده … ترغب في العمل»: somebody describing the job they want. «مطلوب … لو عايز تقدّم ابعت بياناتك» stays a company's post. */
export const seeksWork = (text: string): boolean => {
  const value = normalizeLoose(text);
  return /(?:^| )(?:انا|بدور|ابحث|خبرتي|اشتغلت|(?:ارغب|يرغب|ترغب) في|(?:عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه) (?:شغل|شغلانه|وظيفه|عمل|اشتغل|فرصه))(?: |$)/u.test(value)
    && !/(?:^| )(?:مطلوب (?!وظيف|شغل|عمل|فرص)\S|للتقديم|(?:ابعت|ابعتوا|ارسل|ارسال|يرسل|ترسل)\S* (?:\S+ ){0,2}(?:بياناتك|سيرتك|سيره|cv|سيفي)|تعلن|نوفر|انضم)/u.test(value);
};
/** «انت ذكاء اصطناعي ولا انسان», «انا بكلم حد حقيقي؟». */
export const asksIfBot = (text: string): boolean => text.trim().length < 80
  && /(?:^| )(?:انت|انتي|انتو|انتوا|حضرتك|ده|دا|بكلم|بتكلم|بيرد)(?: \S+){0,4} (?:روبوت|ربوت|بوت|انسان|بني ادم|ذكا\S* \S*صطناعي\S*|(?:حد|شخص) (?:حقيقي|بجد))(?: |$)/u.test(normalizeLoose(text));

const erasure = list('امسح بياناتي · امسح بيناتي · امسح بيناتى · امسح بيانتي · امسح بيانتى · امسح بيناتي كلها · مسح بياناتي · امسحوا بياناتي · امسحلي بياناتي · احذف بياناتي · احذفوا بياناتي · امسح كل بياناتي · امسح الداتا بتاعتي · delete my data · erase my data · امسح البيانات بتاعتي · امسحوا البيانات · احذف البيانات · احذفوا البيانات · امسح الداتا · امسحوا الداتا · امسح كل حاجه عني');
// These whole-command words are Sanad-only: on the sales line they are ambiguous.
const sanadStopWords = [
  ...list('بطل · بطلوا · كفاية · كفايه'),
  ...['مش عايز', 'مش عاوز', 'مش عايزه', 'مش عاوزه', 'لا اريد'].flatMap(verb =>
    ['رسايل', 'رسائل'].flatMap(object => [verb + ' ' + object, verb + ' ' + object + ' تاني'])),
  ...['وقف', 'وقفوا', 'بطل', 'بطلوا', 'ايقاف'].flatMap(verb => ['الرسايل', 'الرسائل'].map(object => verb + ' ' + object)),
].map(normalizeLoose);
const controlFillers = [...fillers, ...list('من فضلك · thanks')];
const erasureFillers = [...controlFillers, ...list('ممكن · يا ريت · عايزك · دلوقتي · من عندكم · من النظام · كلها')];
function controlText(text: string, polite: readonly string[]): string {
  let value = exactText(text);
  let previous: string;
  do {
    previous = value;
    for (const filler of polite) {
      if (value.startsWith(`${filler} `)) value = value.slice(filler.length).trim();
      if (value.endsWith(` ${filler}`)) value = value.slice(0, -filler.length).trim();
    }
  } while (value !== previous);
  return value;
}
// Use the same 80-character boundary as looksLikeJobPost: pasted CVs/posts and long
// transcripts need confirmation, even when they contain a valid control phrase.
const CONTROL_LONG_MESSAGE_CHARS = 80;
// A refusal to a price, a menu choice or a question must never erase an account.
const objections = list('مش موافق · مش موافقة · مش موافقه · غير موافق · غير موافقة · مش موافق على استخدام بياناتي · مش موافقة على استخدام بياناتي · انا مش موافق · انا مش موافقة · لا اوافق');
export const searchObjection = (text: string) => text.length < CONTROL_LONG_MESSAGE_CHARS
  && !/[?؟❓❔]/u.test(text) && objections.includes(normalizeLoose(commandText(text)));
export const withdrawSearch = (text: string, noticeAtMs: number | undefined | null, atMs: number) =>
  noticeAtMs != null && atMs >= noticeAtMs && searchObjection(text);
// Audit Dec 21: «امسح بياناتي؟» / «امسح بياناتي ❌» are questions/refusals, never the destructive command.
export const isErasureRequest = (text: string): boolean => text.trim().length < CONTROL_LONG_MESSAGE_CHARS
  && approvalCore(text) !== null && erasure.includes(controlText(text, erasureFillers));
export const isStopRequest = (text: string): boolean => text.trim().length < CONTROL_LONG_MESSAGE_CHARS
  && ([text, normalizeText(text), text.replace(/ـ/g, '')].some(isOptOutMessage)
    || sanadStopWords.includes(controlText(text, controlFillers)));
/** «عايز تمسحوا بياناتي», «ممكن توقفوا الرسايل»: asked in their own words, so it is confirmed first. */
const asksControl = (text: string): 'erasure' | 'stop' | null => {
  const value = normalizeLoose(text);
  if (/(?:^| )(?:مش|ولا|بلاش|غير) (?:\S+ ){0,2}\S{0,2}(?:مسح|وقف)/u.test(value)) return null;
  if (/(?:^| )[وف]?(?:[اتني]|ي?ت)?(?:مسح|حذف)(?!\S*ش(?: |$))\S* (?:\S+ ){0,2}(?:بياناتي|بيناتي|بيانتي|معلوماتي|داتا)(?: |$)/u.test(value)) return 'erasure';
  // «يا ريت نمسح البيانات» at the offer got a goodbye. «ادخال ومسح البيانات» and «امسح بيانات الشركة» are work and the CV.
  if (/(?:^| )[وف]?[اتن](?:مسح|حذف)(?:و|وا|ي|لي|ولي)? (?:كل )?بيانات(?: (?:كلها|دي|خالص|خلاص|بقي|(?:من )?عندكم|(?:من )?عندكو|لو سمحت\S?|من فضلك))*$/u.test(value)) return 'erasure';
  if (!/(?:^| )(?:cv|سيره|سيرتي)(?: |$)/u.test(value) && /(?:^| )[وف]?[اتني]?(?:مسح|حذف|شيل)(?!\S*ش(?: |$))\S* (?:رقمي|رقم بتاعي|رقم موبايلي|رقم تليفوني)(?: (?:من (?!(?:ال)?(?:ملف|بيانات|cv|سيره|كارت|صفحه|سي)(?! (?:\S+ ){0,2}(?:عندكم|عندكو|بتاعكم|بتاعكو|بتاعتكم|لديكم)(?: |$))(?!\S*ك[مو](?: |$)))|خالص|خلاص|لو) ?.*)?$/u.test(value)) return 'erasure';
  // «امسحوا كل حاجة عندكم عني». «امسح كل معلومات الشركة القديمة عندكم» is about a line of the card.
  if (!/(?:^| )(?:ال)?(?:شركه|خبره|خبرات|شغل|وظيفه|كورس\S*|مهار\S*|قديم\S*)(?: |$)/u.test(value) && /(?:^| )[وف]?[اتني]?(?:مسح|حذف)(?!\S*ش(?: |$))\S* (?:كل|اي) (?:حاجه|شي|المعلومات|معلومات|بيانات) (?:\S+ ){0,3}(?:عني|تخصني|بتاعتي|عندكم|عندكو)(?= |$)/u.test(value)) return 'erasure';
  // «متكلمونيش تاني», «بطلوا تبعتولي», «كفاية رسايل», «هعملكم بلوك». «متبعتليش مبيعات تاني» names a job and is not one.
  if (/^(?:(?:لو سمحت\S*|من فضلك\S*|خلاص|بس|بقي|انا|و|ياريت|يا ريت|رجاء|ارجوكم) )*(?:(?:لا )?(?:ما? ?ت(?:كلم|راسل)(?!ت)\S*ش|(?<=لا )ت(?:كلم|راسل)(?:ني|وني)|(?:محدش|ماحدش) ي(?:كلمني|راسلني|بعتلي)(?= (?:\S+ )?(?:تاني|خلاص|خالص|بقي)(?: |$))|شيل(?:ني|وني) (?:من|برا|بره) (?:ال)?(?:قايمه|ليسته|جروب|رسايل)|ما? ?تبعت\S*وش(?= (?:\S+ )?(?:رسايل|رسائل|تاني|خلاص|خالص|بقي)(?: |$))|ما? ?تبعت\S*ش(?= (?:(?:لي|ليا|حاجه|اي حاجه|رسايل|رسائل|اي رسايل) )*(?:تاني|خلاص|خالص|بقي)(?: |$))|مش (?:عايز|عاوز)(?:كم|كو|كوا|ك|ينكم) ت(?:كلم|بعت|راسل)\S*|لا ت(?:رسل|بعت|راسل|كلم)(?:وا|ون|و|ي)?(?:لي|ني)?(?: (?:لي|ليا))?(?: اي)? (?:شي|حاجه|رسايل|رسائل|تاني))(?: (?:لي|ليا|حاجه|اي حاجه|رسايل|رسائل|اي رسايل))?(?: (?:تاني|خلاص|خالص|بقي|لو سمحت\S*|من فضلك\S*))*(?: (?:علي (?:ال)?رقم (?:ده|دا)|(?:(?:انا|خلاص|عشان|علشان) )*(?:(?:لقيت|لاقيت) شغل|اشتغلت|اتعينت|مش مهتم\S?|مش محتاج\S?)))?|(?:بطل|بطلوا|بطلو) (?:[تب]ت?بعت\S*|رسايل|رسائل|ازعاج|زن)(?: (?:لي|ليا|رسايل|رسائل|حاجه|تاني|خلاص|بقي))*|(?:مش|مو) (?:عايز|عايزه|عاوز|عاوزه|عوزه|محتاج|محتاجه) (?:اي )?(?:رسايل|رسائل)(?: (?:منكم|منك|تاني|خلاص|خالص|سند))*|كفايه (?:رسايل|رسائل|ازعاج|زن|كده رسايل)(?: (?:بقي|خلاص|لو سمحت\S?))*|(?:انا )?(?:هعمل|هعملك|هعملكم|هعملكو|هديك|هديكم|هديكو) (?:لكم |ليكم )?بلوك\S*)$/u.test(value)) return 'stop';
  return /(?:^| )[وف]?(?:[اتني])?وقف(?!\S*ش(?: |$))\S* (?:\S+ )?(?:رسايل|رسائل|رساله|اشعارات)(?: |$)/u.test(value) ? 'stop' : null;
};
export function controlMention(text: string): 'erasure' | 'stop' | null {
  if (phrase(text, erasure) && !isErasureRequest(text)) return 'erasure';
  const asked = isErasureRequest(text) || isStopRequest(text) ? null : asksControl(text);
  if (asked || text.trim().length < CONTROL_LONG_MESSAGE_CHARS) return asked;
  return [text, normalizeText(text), text.replace(/ـ/g, '')].some(hasOptOutMention)
    || phrase(text, sanadStopWords) ? 'stop' : null;
}
/** «لقيت شغل الحمد لله»: the good reason to have stopped. */
export const foundJob = (text: string): boolean => /(?:^| )(?<!لو )(?:لقيت|لاقيت|اتعينت|استلمت) (?:\S+ )?(?:شغل|شغلانه|وظيفه|عمل)(?: |$)/u.test(normalizeLoose(text))
  && !/(?:^| )(?:عايز\S*|عاوز\S*|محتاج\S*|بدور|ادور)(?: |$)/u.test(normalizeLoose(text));
/** «عايز فلوسي», «الغي الاشتراك»: about money already paid; a person answers. */
export const refundOrCancel = (text: string): boolean => text.trim().length < 160
  && /(?:^| )(?:فلوسي|فلوسنا|استرداد|استرجاع|\S{0,3}رجع\S* (?:\S+ ){0,3}?(?:فلوس\S*|حقي|حقنا|مبلغ|اشتراك|[0-9]{3}|(?:دفعت|حولت|سددت)\S*)|\S{0,3}(?:الغي|الغاء|لغي)\S* (?:ال)?اشتراك\S*)(?: |$)/u.test(normalizeLoose(text));
/** After «وقف»: did they ask to go on? `resume` = the stop was a mistake, or «كمّل»; `request` = they want something now (a job, the price, to
 * subscribe, a payment). Campaign 2026-12-23: «لا انا اتلغبطت» and «عايزه اشترك معاكم» two minutes after a mistaken «وقف» got silence. Thanks, «تمام»,
 * a number and every refusal stay silent. */
export function comesBack(text: string): 'resume' | 'request' | null {
  if (text.trim().length >= 160 || isStopRequest(text) || isErasureRequest(text) || declinesOffer(text) || refundOrCancel(text)) return null;
  const value = normalizeLoose(text);
  if (/^(?:(?:لا|انا|معلش|بس|اسف|اسفه|سوري|والله) )*(?:مش|مو|ما|ولا|مكنتش|ماكنتش) (?:كنت |كان )?(?:عايز\S*|عاوز\S*|عوز\S*|قصد\S*|اقصد) (?:اني |ان |انكم )?[انت]{1,2}وقف(?:وا)?(?: (?:ال)?(?:رسايل|رسائل|خدمه|اشتراك|حاجه))?$|^(?:لا )?انا (?:ما)?م?وقفتش(?: حاجه)?$|^(?:(?:لا|انا|معلش|بس|طب|طيب) )*متوقف(?:وا?)?ش(?: (?:رسايل|رسائل|خدمه|حاجه))?$/u.test(value)) return 'resume';
  // «متبعتليش وظايف تاني», «ليه لسه بتبعتوا»: a complaint about the messages never starts them again.
  if (/(?:^| )(?:و?م\S{3,}ش|و?بلاش|كفايه|بطل\S*|ليه|لسه)(?: |$)/u.test(value.replace(/(?:^| )(?:مقصد(?:ت)?ش|م(?:ا)?كنتش (?:اقصد|قصدي)|مكانش قصدي)(?= |$)/gu, ' اتلغبطت'))
    || controlMention(text) !== null || refusesJob(text) || foundJob(text) || withoutSubscription(text)
    || /(?:^| )و?(?:مش|مو|بلاش|مبقتش|مابقتش) (?:\S+ )?(?:عايز\S*|عاوز\S*|عوز\S*|محتاج\S*|هشترك|اشترك|هكمل|اكمل|مهتم\S*|حابب|حابه)(?: |$)|(?:^| )و?(?:مش|مو|ولا) (?!قصدي)(?:\S+ ){0,2}[هاحن]{0,2}(?:كمل|رجع)\S*(?: |$)/u.test(value)) return null;
  const intent = paywallIntent(text, true);
  if (intent === 'subscribe' || intent === 'price' || intent === 'payment' || startsNow(text)) return 'request';
  // Their own mistake, said first: «انتوا لخبطتوا بياناتي» and «بتبعتولي بالغلط» are complaints about us.
  if (/^(?:(?:لا|انا|معلش|بس|اسف|اسفه|سوري|والله|كان|كانت|ده|دي|دا|جت|جات|وقف|كلمه|رساله) )*(?:(?:اتلغبطت?|اتلخبطت?)(?! (?:\S+ )?(?:بيانات|معلومات|رسايل|رسائل|وظايف|عند|اسم|رقم|cv|سيره)\S*)|انا (?:لغبطت|لخبطت|غلطت)|غلطت|(?:(?:بعت|كتبت|وقفت|دوست|دست|ضغطت)(?:ها|ه)? (?:\S+ )?)?بالغلط)(?: |$)|^(?:start|ابدا)$/u.test(value)) return 'resume';
  if (/(?:^| )(?:مقصدش|مقصدتش|مكنتش اقصد|ماكنتش اقصد|مش قصدي|مكانش قصدي|رجع(?:ني|وني|يني)|رجع(?:لي|ولي|هالي|هولي) (?:\S+ )?(?:رسايل|رسائل|وظايف|خدمه|بحث)|شغل(?:وا|ي)? (?:ال)?(?:رسايل|رسائل)|ابعتو?لي (?:\S+ )?تاني|(?:عايز|عايزه|عاوز|عاوزه|عوزه|حابب|حابه) ارجع|كمل|كملي|كملوا|نكمل|اكمل)(?: |$)/u.test(value)) return 'resume';
  return routingIntent(text) === 'job' ? 'request' : null;
}
export const controlConfirmationReply = (text: string): boolean => approvalCore(text) !== null
  && exact(text, list('1 · ايوه · ايوا · اه · نعم · yes'));
/** What they say to «ابعت 1 للمسح، أو 2 نكمّل». `maybe` = a yes that can belong to the question underneath («موافق», «تمام»). null = an ordinary message. */
export function erasureAnswer(text: string): 'yes' | 'maybe' | 'no' | null {
  const value = normalizeLoose(text);
  if (yesNo(text) === 'no' || comesBack(text) === 'resume'
    || /(?:^| )(?:(?:مش|بلاش) (?:\S+ )?\S{0,2}(?:مسح|حذف)|لا ت(?:مسح|حذف)|م(?:ا ?)?[اتن]?(?:مسح|حذف)\S*ش)/u.test(value)) return 'no';
  if (controlConfirmationReply(text) || value === 'واحد' || confirmsControl(text, 'erasure')) return 'yes';
  // Asked again in their own words. A question about it is not the order.
  if (controlMention(text) === 'erasure' && text.length < CONTROL_LONG_MESSAGE_CHARS)
    return /[?؟]/u.test(text) || /(?:^| )(?:هل|هو|ينفع|ازاي|ليه|يعني)(?: |$)/u.test(value) ? 'maybe' : 'yes';
  return yesNo(text) === 'yes' || leadingYes(text) || consentInWords(text) ? 'maybe' : null;
}

const jobs = list('بدور على شغل · بدور علي وظيفه · عايز شغل · عاوز شغل · محتاج شغل · محتاجه شغل · عايزه شغل · دور لي على شغل · دورلي على شغل · وظيفه · وظايف · وظائف · شغلانه · تقديم على وظايف · فرصه شغل · job · jobs · looking for a job · سند · تدورلي على شغل · ادور على شغل · وادور على شغل · وبدور على شغل · ابحث عن شغل · ابحث عن عمل · بدور على عمل · بدور على فرصه عمل · ابحث عن فرصه عمل');
const cvCreate = list('اعمل cv · اعملي cv · اعملى cv · عمل cv · عايز cv · عاوز cv · عايزه cv · محتاج cv · محتاجه cv · cv جديد · تعديل cv · اعدل cv · تصميم cv · اكتب cv · اعمل سيره ذاتيه · سيره ذاتيه جديده · عايز سيره ذاتيه · وعايز cv · need a cv · need cv · i need a cv · make my cv · make a cv · write my cv · cv writing · update my cv · fix my cv · new cv · create a cv · اظبط cv · اظبطلي cv · ظبطلي cv · تظبيط cv · تعديل ال cv · اعدلي cv · اعدللي cv · عايز اظبط cv · محتاج اظبط cv');
// Merely owning/sending a CV is intentionally absent from cvCreate.
// Egyptian spellings vary («معايا»/«معايه»/«معاي»); «سيفي»/«سي في» already normalise to cv. Owner's test 2026-11-22.
const noCv = list('معنديش cv · ماعنديش cv · ما عنديش cv · مش معايا cv · مش معايه cv · مش معاي cv · مش معانا cv · معييش cv · معيش cv · ممعيش cv · مفيش cv · مفيش عندي cv · معنديش سيره ذاتيه · ماعنديش سيره ذاتيه · مش معايا سيره ذاتيه · مش معايه سيره ذاتيه · لسه معملتش cv · لسه ما عملتش cv · معملتش cv · i dont have a cv · i don t have a cv · no cv · dont have a cv');
const bothExact = list('الاتنين · الاثنين · الاتنين مع بعض · الاتنين يا ريت');
const routingPrices = list('بكام · السعر · الاسعار · سعر · تكلفه · كام السعر · how much · price');
const LINKEDIN = '(?:ال)?(?:لينكد|لنكد|لينكيد|لنكيد) ?(?:ان|ين|اين)|linked ?in';
/** «لينكدإن» alone is what Sanad tells them to write; longer, they must ask for the profile itself, not for jobs found there. */
const linkedinOnly = new RegExp(`^(?:[1-5] )?(?:${LINKEDIN})$`, 'u');
const linkedinOrder = new RegExp(`(?:^| )(?:عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه|ممكن|اعمل|اعملي|اعمللي|تعملي|تعمللي|تعملولي|عمل|انشاء|اظبط|اظبطلي|ظبطلي|تظبيط|تظبطلي|تظبطولي|اعدل|تعديل|تحسين|احسن|بكام|كام|سعر|تكلفه)(?: (?:لي|علي|ال)?(?:بروفايل|البروفايل|بروفايلي|حساب|حسابي|الحساب|صفحه|صفحتي|ملف|ملفي)(?: (?:علي|في|ع))?)? (?:${LINKEDIN})(?= |$)`, 'u');
export const wantsLinkedin = (text: string): boolean => {
  const t = normalizeLoose(text);
  return linkedinOnly.test(t) || !/https?:|www\.|linkedin\.com/iu.test(text) && t.split(' ').length <= 14 && linkedinOrder.test(t);
};
export type RoutingIntent = 'job' | 'linkedin' | 'cv' | 'both' | 'no_cv' | 'price' | 'mixed';
/** «بدوّرعلى شغل», «ببددوّر على شغل»: the ad's own text retyped with a lost space or a doubled letter. */
const gluedJob = (text: string): boolean => /^[12]?(?:انا)?بدور(?:علي|ع)(?:شغل|وظيفه|عمل(?![اي]))/u.test(normalizeLoose(text).replace(/\s+/gu, '').replace(/(.)\1+/gu, '$1'));
/** «مش محتاج منكم شغل»: the whole message turns a job down. */
export const refusesJob = (text: string): boolean => /^(?:لا |انا |شكرا )*(?:مش|مو) (?:محتاج|محتاجه|عايز|عايزه|عاوز|عاوزه)(?: \S+){0,2} (?:شغل|وظيفه)(?: (?:دلوقتي|خلاص|تاني))?$/u.test(normalizeLoose(text));
export function routingIntent(text: string): RoutingIntent | null {
  text = text.replace(/^(\s*[12١٢۱۲])(?=\p{L})/u, '$1 '); // «1ابحث عن شغل»
  if (phrase(text, noCv)) return 'no_cv';
  if (exact(text, bothExact) || phrase(text, listBoth)) return 'both';
  if (!phrase(text, cvCreate) && wantsLinkedin(text)) return 'linkedin';
  if (phrase(text, routingPrices) || exact(text, barePrice)) return 'price';
  const job = !refusesJob(text) && (phrase(text, jobs) || exact(text, bareJob) || phrase(text, list('بدور ع شغل · بدور ع وظيفة · بدور ع وظيفه · شغل من البيت · مش لاقي شغل · مش لاقيه شغل')) || gluedJob(text));
  const cv = phrase(text, cvCreate) || exact(text, bareCv);
  return job && cv ? 'mixed' : cv ? 'cv' : job ? 'job' : null;
}
const listBoth = list('الاتنين مع بعض');
const barePrice = list('بتاخدو كام · بتاخدوا كام · بتاخد كام · هتاخدو كام · هتاخدوا كام · هتاخد كام · عايزين كام · كام · كام في الشهر');
const bareJob = list('شغل · عن شغل · بحث عن شغل · 1 شغل · 1 عن شغل · 1 بحث عن شغل');
const bareCv = list('cv · سيره ذاتيه');
/** «CV», «سي في» and nothing else. */
export const saysOnlyCv = (text: string): boolean => exact(text, bareCv);

const menuLabels = [
  list('موافق · صح · بدوّر على شغل · أي مكان في القاهرة الكبرى · أي مكان في القاهرة الكبرى القاهرة والجيزة · أدّيت الخدمة · فوراً'),
  list('مش موافق · عدّل · عايز أعمل CV · محافظتي بس · معفي · خلال أسبوعين'),
  list('إعفاء مؤقت · خلال شهر'), list('مؤجل · أكتر من شهر'), list('مش منطبق عليّا'),
];
export function menuChoice(text: string): 1 | 2 | 3 | 4 | 5 | null {
  if (negativeMarker.test(text)) return null;
  const raw = text.trim();
  const keycap = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'].indexOf(raw);
  if (keycap >= 0) return (keycap + 1) as 1 | 2 | 3 | 4 | 5;
  const value = exactText(text);
  for (const n of [1, 2, 3, 4, 5] as const) {
    if (value === String(n) || menuLabels[n - 1].some((label) => value === `${n} ${label}`)) return n;
  }
  return null;
}
/** Context-specific labels: a phrase must identify exactly one offered option. */
export function menuLabelChoice(text: string, labels: readonly (readonly string[])[]): number | null {
  if (negativeMarker.test(text)) return null;
  const value = exactText(text);
  const numbered = /^([1-5])(?:\s+(.+))?$/u.exec(value);
  if (numbered) {
    const n = Number(numbered[1]);
    return n <= labels.length && (!numbered[2] || labels[n - 1].some(a => exactText(a) === numbered[2])) ? n : null;
  }
  // Negated option 5 / refused consent are complete labels in their own right.
  const exactMatches = labels.flatMap((aliases, i) => aliases.some(a => exactText(a) === value) ? [i + 1] : []);
  if (exactMatches.length === 1) return exactMatches[0];
  if (/(?:^|\s)(?:مش|لا|غير|موش|مفيش)(?:\s|$)/u.test(value)) return null;
  const hits = labels.map(aliases => aliases.map(exactText).filter(label =>
    value.length >= 3 && (` ${label} `.includes(` ${value} `) || ` ${value} `.includes(` ${label} `))));
  const matches = hits.flatMap((found, i) => found.length ? [i + 1] : []);
  if (matches.length === 1) return matches[0];
  // Audit #18: a qualified label beats the bare word inside it («معفي مؤقت» ⊃ «معفي», «شهر ونص» ⊃ «شهر»);
  // unrelated labels («معفي أو مؤجل») stay ambiguous.
  const longest = hits.flat().sort((a, b) => b.length - a.length)[0];
  if (!longest || !hits.flat().every(label => ` ${longest} `.includes(` ${label} `))) return null;
  const owner = hits.flatMap((found, i) => found.includes(longest) ? [i + 1] : []);
  return owner.length === 1 ? owner[0] : null;
}
// «موافق» and «1» typed together (one message, two lines) is still one answer to the consent question
// (campaign 2026-12-21: «موافق\n1» fell through to unknown and the second unknown paged a human; the typo «موفق»
// sent twice did the same).
const yes = list('موافق · موافقه · اوافق · انا موافق · موافق جدا · نعم · ايوه · ايوا · اه · ايوه موافق · اه موافق · تمام موافق · ok · okay · yes · agree · i agree · 1 · 1 موافق · موافق 1 · موافقه 1 · 1 موافقه · انا موافق 1 · موافق موافق · نعم موافق · موافق تمام · موفق · انا موفق · موفقه · مزافق · موافف · مواقق · موافئ'
  // Owner 1-أ (Dec 21): Egyptian everyday yes-words answer a yes/no question («ماشي» was refused twice in a live test).
  + ' · ماشي · اوك · اوكي · اوكيه · تمام · تمام كده · تمام كدا · صح · صح كده · صح كدا · ماشي موافق · اوك موافق · تمام يا باشا · ماشي يا باشا'
  + ' · خلاص موافق · طيب تمام · تمام طيب · طيب ماشي · تمام ماشي · ماشي تمام · يلا · يلا بينا · اكيد · طبعا');
const no = list('2 · خلاص مش موافق · لا مش موافق · انا مش موافق · لا · لاء · لأ · مش موافق · غير موافق · لا شكرا · مش عايز · no · ارفض · رافض · رافضة · خلاص مش موافقة · لا مش موافقة · انا مش موافقة · مش موافقة · غير موافقة · 2 مش موافق · مش موافق 2 · مش موفق');
/** «1موافق», «2عدل»: the choice number typed against its label. */
const unglued = (text: string): string => text.replace(/^(\s*[12١٢۱۲])(?=\p{L})/u, '$1 ');
export function yesNo(input: string): 'yes' | 'no' | null {
  const text = unglued(input);
  if (negativeMarker.test(text)) return null;
  return approvalCore(text) !== null && exact(text, yes) ? 'yes' : exact(text, no) ? 'no' : null;
}
/** «موافق» on the first line, then more about the work: the yes counts and the rest is kept (campaign 2026-12-22). */
export function leadingYes(text: string): { rest: string } | null {
  const [first, ...more] = text.trim().split(/\n+/u), rest = more.join('\n').trim();
  if (!rest || yesNo(first) !== 'yes' || yesNo(text) !== null || /[?؟]/u.test(rest)) return null;
  // The lines under it may take the yes back: «موافق\nبس مش عايزكم تحللوا بياناتي». «اشتغلت بعد التخرج» does not.
  return more.some(line => yesNo(line) === 'no') || unsaysYes(text) || refusesAnalysis(rest) || limitsUse(normalizeLoose(rest)) || aboutTheWork.test(normalizeLoose(rest)) || !besideIsTheirs(words(rest)) ? null : { rest };
}
/** «موافق على محاسب التكاليف», «موافق أنزل مقابلة بكره»: a yes to the work, not to what we do with the data. */
const aboutTheWork = /^(?:(?:انا|اني|ان|جدا|طبعا) )*(?:(?:علي|ع) (?!(?:ان|انكم|انك|انه) (?:\S+ )?\S{0,3}(?:حلل|ستخدم|خزن)|(?:كل|كله|كلو|كده|كدا|ده|دا|طول|بركه|كلام|شروط|شرط|طلب|\S{0,3}(?:استخدام|تحليل|بيانات|معلومات|خصوصي\S*|سياسه|ذكا))(?: |$))\S|علي(?:ها|هم)(?: |$)|(?:اشتغل|اقدم|انزل|اسافر|احضر|اروح|اكون|ابقي|اجي|اجرب|استلم)(?: |$))/u;
/** What follows a yes takes it back: a refusal, a condition, or a limit on what we do with the data. */
function limitsUse(rest: string): boolean {
  // «مدخل بيانات من غير خبره» is about the work.
  const ours = ourUse.test(rest.replace(/(?:^| )(?:ادخال|مدخل|مدخله|محلل|محلله|قواعد|قاعده) بيانات(?= |$)/gu, ' '));
  // «تستخدم اسمي بس» limits us; «وابعتلي وظايف في القاهره بس» says where they want the work, «اسمي محمد علي بس» who they are.
  if (/(?:استخدم|ستخدم|حلل|خزن|اسمي|رقمي|بياناتي)(?: (?!\S?ابعت|\S?دور|وظايف|وظيفه|شغل|في |ف )\S+)* (?:بس|فقط)$/u.test(rest.replace(/(?:^| )(?:و|انا )?اسمي (?!و?رقمي|بس|فقط)\S+(?: (?!بس|فقط)\S+){0,3}/gu, ' '))) return true;
  return wantsErased.test(rest) || keepsAway.test(rest) || ours && (saysNo.test(rest) || /(?:^| )و?(?:بدون|من غير|بلاش|بلا|الا|ماعدا|غير|بشرط|لو|بس لما|بعد ما)(?= |$)/u.test(rest))
    || /^(?:(?:انا|لا|بس|لكن|ولكن|خلاص|طيب|معلش|اسف|اسفه) )*(?:مش|غير) (?:موافق|موافقه|عايز|عايزه|عاوز|عاوزه|دلوقتي|دلوقت)(?: |$)/u.test(rest) && !/(?:^| )(?:شغل|مبيعات|مندوب|وظيفه|وظايف|تارجت)(?: |$)/u.test(rest)
    || /^(?:بس|لكن|ولكن|لو|ولو|بشرط|لما|بعد ما|قبل ما|لسه|استني\S*)(?: |$)/u.test(rest) && limits.test(rest);
}
/** Polite words around a yes, and the word «خصوصية» copied from the older notice. */
const yesWrap = /(?:^| )[وب]?(?:ان ?شاء? الله|باذن الله|يا ?ريت|بسرعه|لو سمحت\S?|من فضلك|يا ?(?:فندم|باشا|بشمهندس|استاذ|ريس)|خصوصيه|علي خصوصيه|طبعا|اكيد|جدا|خالص|علي بركه الله|توكلنا علي الله)(?= |$)/gu;
const agrees = /^(?:(?:ايوه|ايوا|اه|نعم|طيب|تمام|اوك|ok|خلاص|انا|ماشي|1) )*(?:موافق|موافقه|موفق|موفقه|اوافق|مزافق|موافف|مواقق|موافئ)(?= |$)/u;
/** Anything that limits or delays the yes makes it no yes: «موافق بس مش دلوقتي», «موافق من غير ذكاء اصطناعي». */
const limits = /(?:^| )و?(?:لو|بشرط|لما|بعد(?! كد[اه])|اول|مين|فين|ازاي|هل|حد|اعرف(?! (?:في|فيه|فيها|اشتغل|استخدم|اعمل|اكتب)(?: |$))|افهم|فهمني|قولي|قولولي|اشوف|نشوف|هشوف|افكر|هفكر|علي (?:وظيف\S*|شغل\S*|مرتب|راتب|سعر)|دلوقتي|دلوقت|بعدين|لسه|استني\S*|بدون|من غير|بلاش|بلا|الا|ماعدا|غير|ع اي|علي اي|ع ايه|علي ايه|ليه)(?= |$)/u;
/** «بس محدش يشوف الكلام ده», «خلاص متبعتوش تاني», «ومش موافق»: a limit, whatever it names. */
const keepsAway = /(?:^| )(?:و|بس )?(?:محدش (?:\S+ )?[ي]\S+|ما?ت(?:بعت|نشر|قول|شارك|عرض|وري|دي|كلم)\S*ش|(?:مش|غير) موافق\S?)(?= |$)/u;
const ourUse = /(?:^| )\S{0,3}(?:بيانات|معلومات|ذكا|تحلل|تحليل|خزن|خصوصي|رسايل|رسائل|واتس|صور|رقم|اسم|سيرفر)/u, saysNo = /(?:^| )و?(?:مش|لا|ولا|ما|مفيش|م\S{2,}ش|متحللو\S*)(?= |$)/u;
/** «امسحوها», «امسح بياناتي», «وقفوا الرسايل» beside a yes: it answers something else, never the consent question. */
const wantsErased = /(?:^| )(?:و|ف)?(?:[اتني]{1,2}(?:مسح|حذف)\S*|(?:مسح|حذف)(?:و|ي)?(?:ها|ه|وها|وه|ني)|(?:مسح|حذف) (?:بيانات|معلومات|رقم|كل)\S*|وقفو\S*|توقفو\S*|الغو\S*|غو(?:ها|ا)?)(?= |$)/u;
/** The consent question answered in a sentence: «موافق ان شاء الله», «موافق وعندي خبرة ٥ سنين», «موافق بس معنديش CV» (campaign 2026-12-23: each heard
 * «ابعت 1 لو موافق» again). Only for that question: «موقف» and «مرافق» are its typos there and other words anywhere else. */
const consentAgain = list('اتفضل · اتفضلي · مفيش مشكله · تمام مفيش مشكله · ماشي مفيش مشكله · معنديش مشكله · معنديش مانع · مفيش مانع · تمام مفيش مانع · قولت موافق · قلت موافق · انا قولت موافق · انا قلت موافق · موافقين · وافقت · انا وافقت · وافقت خلاص · خلاص وافقت · تمام كمل · يلا كمل · يلا نكمل · تمام نكمل · ماشي كمل · اه كمل · ايوه كمل · واحد');
/** «اه ماشي حللوا», «ايوه يا باشا ابدأ»: a yes in their own words, with others around it that no list has. It counts only where a model heard a plain yes as well (#176). */
export function ownYes(input: string): boolean { return !unsaysYes(input) && plainYes(words(unglued(input))); }
const YES_WORD = /^(?:اه|اها|ايوه|ايوا|نعم|ماشي|اوك|اوكي|اوكيه|ok|okay|yes|اكيد|طبعا|اتفقنا|موافق\S?|موافقين|اوافق|وافقت|حلل(?:و|وا|ي|ها|وها|ه|وه)?|كمل(?:و|وا|ي)?|نكمل|اتفضل\S*)$/u;
const BESIDE_YES = /^(?:و|طب|طيب|تمام|خلاص|يلا|بينا|انا|ابد[اؤوي]\S{0,3}|نبدا|تحليل|براحتك\S*|راحتك\S*|علي|بركه|الله|حضرتك|عادي|كده|كدا|جدا|بياناتي|بيانات|معلوماتي|زي|ما|تحب\S*|تشوف\S*|انت|انتي|انتم|انتو|انتوا|شكرا|ربنا|يكرمك\S*|يخليك\S*|يبارك\S*|و?ربنا|يوفق\S*|تم|و?مستني\S*|انتظار\S*|شي|نتشرف|اتشرف|يشرفن\S*|1|واحد|صح|بسرعه|دلوقتي|دلوقت)$/u;
/** Every word belongs to a yes, and one of them is it. «اه التانية» picks a job, «ماشي بلغني» asks for jobs, «انت حللت بياناتي» asks what happened. */
const plainYes = (value: string): boolean => { const each = value.split(' ');
  // «انت موافق» asks us.
  return each.length <= 10 && !/^(?:انت\S{0,2}|حضرتك) /u.test(value) && each.some(word => YES_WORD.test(word)) && each.every(word => YES_WORD.test(word) || BESIDE_YES.test(word)) && (!/(?:^| )(?:بيانات|بياناتي|معلوماتي)(?= |$)/u.test(value) || /(?:^| )(?:حلل|تحليل)/u.test(value)); };
/** The one gate for the yes to the analysis (#176). Whoever heard a yes, a rule, a number, a file's caption or a model, nothing is recorded when the same message also
 * says no to it or asks: «2 مش موافق», «موافق بس مش موافق تحللوا بياناتي», «2؟». The question is asked again, which costs one message. */
export function unsaysYes(text: string): boolean {
  if (/[?؟⁇⁈⁉❓❔]/u.test(text) || negativeMarker.test(text) || agreesToWhat(text) || refusesAnalysis(text)) return true;
  // «موافق بس مش موافق على المبيعات» turns down a job.
  const value = words(text).replace(/(?:^| )[وف]?(?:مش|غير|مو) (?:موافق|موافقه|هوافق)(?: \S+){0,3} \S{0,3}(?:شغل|مبيعات|مندوب|وظيفه|وظايف|تارجت)(?= |$)/gu, ' ');
  return NO_TO_IT.test(value) || NO_TO_READING.test(ownWork(value));
}
const NO_TO_IT = /(?:^| )[وف]?(?:مش|غير|مو|موش|لا) (?:موافق|موافقه|موافقين|هوافق|اوافق)(?= |$)|(?:^| )[وف]?(?:رجعت في|راجعت نفسي|غيرت راي\S*|هونت|اتراجع\S*|بتراجع)(?= |$)/u;
const NO_TO_READING = /(?:^| )[وف]?(?:مش|مو|لا|بلاش|بدون|من غير|محدش)(?: \S+){0,2} (?!محلل)\S{0,3}(?:حلل|تحليل|ذكا)\S*(?= |$)|(?:^| )[وف]?ما? ?ت?(?:حلل|ستخدم|قر[اويء]|خزن)\S*ش(?= |$)/u;
/** «موافق» itself, with the typos it is heard with at that question. */
export const namesTheYes = (text: string): boolean => /(?:^| )[وف]?(?:ا?وافق\S?|موافق\S?|موافقين|موفق|موفقه|موقف|مرافق|مزافق|موافف|مواقق|موافئ|agree)(?= |$)/iu.test(words(text));
/** What a yes may be to: our own question. «على الوظيفة», «عالشغل» and «على التانية» are to something else. */
const TO_OUR_QUESTION = /^(?:(?:علي|ع) (?:(?:ان|انكم|انك|انه|انو) (?:\S+ )?\S{0,3}(?:حلل|ستخدم|خزن|قرا)\S*|استخدام|تحليل|تخزين|بيانات\S*|معلومات\S*|خصوصي\S*|سياسه|ذكاء?|(?:كل )?(?:شروط|شرط|كلام|طلب|حاجه|شي|ده|دا|كده|كدا)|كل|كله|كلو|طول|بركه)|[اتن]?حلل\S*|ابد[اؤوي]\S{0,3}|كمل\S*)(?: (?:كل|كلها|ده|دي|دا|بيانات\S*|معلومات\S*|مرسله|cv|سيره|ذاتيه|ملفي|ب?ذكاء?|اصطناعي|الله|خصوصيه|سند))*(?= |$)/u;
/** After it only what they say of themselves and of the work they want: «وعندي خبرة ٥ سنين», «بس الشغل يكون قريب من البيت», «معنديش CV». Anything else is asked again. */
const OF_THEMSELVES = /(?:^| )(?:[وفب]|لل?)?(?:خبر\S*|سنه|سنين|سنوات|سنتين|شهور|ساعه|ساعات|شيفت\S*|مرتب|راتب|قريب\S*|بيت|بيتي|عربي|انجليزي|طالب\S*|خريج\S*|متخرج\S*|اسمي|سني|عمري|عندي|معايا|معاي|معنديش|ماعنديش|كنت|اشتغلت|بشتغل|شغال\S*|cv|سيره|بعرف|بجيد|اعرف في\S*|حاصل|موهل\S*|دبلوم|بكالوريوس|ليسانس|ساكن\S*|مكان|عنوان|محافظ\S*|مجال\S*|تخصص\S*|شوون|شئون|شؤون|قانوني\S*|اداري\S*|وظايف في|فرصه|فرص|(?:محتاج|محتاجه|عايز|عايزه|عاوز|عاوزه|بدور علي) (?:اي )?(?:شغل|وظيفه|فرصه|اشتغل))(?= |$)/u;
const TAKES_BACK = /(?:^| )(?:مش|مو) (?:عايز\S?|عاوز\S?|موافق\S?)$|(?:^| )(?:[وفب]|لل?)?(?:لا|ان كان\S*|اذا|طالما|سوال\S*|ينفع|ممكن|\S?رفض\S*|حاله|شرط|مجان\S*|ببلاش|فلوس\S*|\S{0,2}دفع\S*|اول\S?|تاني\S?|تالت\S?|اخير\S?|رقم \d|[هحتين]{0,2}بلغ\S*|\S?نبه\S*|عرفني\S*|شرك\S*|طرف|رقمي(?! \d)|\S?قر(?:[او]|ي(?!ب))\S*|\S?شوف\S*|بيانات\S*|معلومات\S*|خصوصي\S*|سيرفر\S*|يعني|معني|ايه|ليه|لايه|كام|بكام|مين|فين|امتي|ازاي|هل|ولا|لو|الا|غير|ما? ?ت(?!خرج)\S{2,}ش)(?= |$)/u;
const besideIsTheirs = (rest: string): boolean => {
  const told = rest.replace(TO_OUR_QUESTION, ' '), without = ownWork(told), own = (without === told ? told : `${without} عندي`).replace(/(?:^| )(?:سنه|فرقه|ترم) (?:اولي|تانيه|تالته|رابعه|اخيره)(?= |$)|(?:^| )[وف]?(?:من غير|بدون|ولا) (?:اي )?(?:خبره|موهل|شهاده|cv)(?= |$)/gu, ' عندي ').replace(/\s+/gu, ' ').trim();
  return !own || own.split(' ').every(word => YES_WORD.test(word) || BESIDE_YES.test(word)) || (OF_THEMSELVES.test(own) || classifyRole(own) !== null) && !TAKES_BACK.test(own);
};
/** «موافق بس ماتبعتوش رقمي لشركات»: a yes to all of it but the companies. With the clause about them taken out, what is left has to be a plain yes: «موافق على الوظيفة بس …»,
 * «ماشي بس لو مجاني و…» are not. `no` = the rest turns down the analysis too. */
export function agreesButNotToSharing(input: string): 'yes' | 'no' | null {
  const value = words(unglued(input)), left = value.replace(SHARING_CLAUSE, ' ').replace(/\s+/gu, ' ').trim();
  if (refusesTheTool(input) || NO_TO_READING.test(ownWork(left)) || /(?:^| )(?:مش|غير) (?:موافق|موافقه|هوافق)(?: \S+){0,2} \S{0,3}(?:حلل|تحليل|ذكا)/u.test(left)) return 'no';
  return left !== value && !/[?؟⁇⁈⁉❓❔]/u.test(input) && !negativeMarker.test(input) && plainYes(left.replace(/(?: (?:و|بس|لكن|ولكن))+$/u, '')) ? 'yes' : null;
}
const SENDS = '\\S{0,3}(?:بعت|شارك|دو|دي|عرض|نشر|وصل|طلع|ظهر|وري|رسل|رسال|روح)\\S*';
const SHARING_CLAUSE = new RegExp(`(?:^| )(?:(?:و|بس|لكن|ولكن) )*(?:[وف]?ما? ?ت(?:بعت|شارك|دي|دو|عرض|نشر|وصل|طلع|ظهر|وري|رسل)\\S*ش|[وف]?(?:من غير|بدون|بلاش|اوع\\S{0,2}|ممنوع) (?:ما )?${SENDS}|[وف]?(?:مش|مو) (?:عايز\\S*|عاوز\\S*|حابب|حابه|موافق\\S*)(?: علي)?(?: ان\\S*)? ${SENDS}|[وف]?(?:مش|بلاش|من غير|بدون)(?= (?:اي )?(?:ال|لل|ل)?شرك))`
  + '(?: [وف]?(?:بيانات\\S*|بيناتي|معلومات\\S*|ملف\\S*|رقمي|سيرتي|اسمي|cv|شخصي|بتاعي|دي|ده|كل))*(?: (?:مع|الي|لاي|اي|علي|ل|لل|خالص|بره|(?:ال|لل|ل|ب)?(?:شرك\\S*|طرف|اطراف|جه\\S*|موقع\\S*|حد|تاني\\S?|تالت|خارجي\\S*)))*(?= |$)', 'gu');
export function consentInWords(input: string): boolean {
  const text = unglued(input).trim();
  if (text.length > 400 || unsaysYes(text) || text.split(/\n+/u).slice(1).some(line => yesNo(line) === 'no')) return false;
  const value = normalizeLoose(text), bare = value.replace(yesWrap, ' ').replace(/\s+/gu, ' ').trim();
  if (exact(bare, yes) || exact(bare, consentAgain) || /^(?:1 )?(?:موقف|مرافق|موفق)$/u.test(bare)) return true;
  if (!agrees.test(bare)) return false;
  const rest = bare.replace(agrees, ' ').trim();
  return besideIsTheirs(words(rest)) && !limits.test(rest) && !limitsUse(rest) && !aboutTheWork.test(rest) && yesNo(rest) !== 'no';
}
/** The order itself, with or without a yes: «امسح» and «موافق امسحوها» under «امسح بياناتك؟», «ايوه وقفوا الرسايل» under the stop question. */
export function confirmsControl(text: string, kind: 'stop' | 'erasure'): boolean {
  // It cannot be undone, so the whole sentence must be the order: «تمام الغوا طلب المسح» and «ايوه كنت بسأل عن المسح» are not.
  return !/[?؟]/u.test(text) && !negativeMarker.test(text) && (kind === 'erasure' ? ORDERS_ERASURE : ORDERS_STOP).test(normalizeLoose(text));
}
const ORDER_YES = '^(?:(?:موافق|موافقه|موفق|اوافق|ايوه|ايوا|اه|نعم|اكيد|طبعا|تمام|ماشي|اوك|ok|1|انا) )*', ORDER_END = '(?: (?:لو سمحت\\S?|من فضلك|خلاص|فورا|حالا|دلوقتي|دلوقت|شكرا|يا فندم))*$';
const ORDERS_ERASURE = new RegExp(`${ORDER_YES}(?:لل?مسح|[اتني]?(?:مسح|حذف)(?:و|وا|ي)?(?:ها|هم|ه|لي|ولي|هالي|هولي)?)(?: (?:كل|كل حاجه|بياناتي|بيناتي|معلوماتي|بيانات|حاجه|رقمي|من عندكم))*${ORDER_END}`, 'u');
const ORDERS_STOP = new RegExp(`${ORDER_YES}(?:[اتني]?(?:وقف|بطل)(?:و|وا|ي)?(?:ها|هم|ه)?)(?: (?:كل|رسايل|رسائل|رساله|اشعارات|ارسال|بعت))*${ORDER_END}`, 'u');
/** «معنديش CV», with nothing about their work and no wish to have one made. */
export const lacksCv = (text: string): boolean => normalizeLoose(text).split(' ').length <= 8 && phrase(text, noCv) && !wantsCvMade(text);
export const wantsCvMade = (text: string): boolean => phrase(text, cvCreate)
  || /(?:^| )(?:و|ف)?(?:[اتنهبي]{0,2}عمل|[اتنهبي]{0,2}كتب|[اتنهبي]{0,2}جهز)(?:لي|ولي|وا|ه|ها|هولي|لى)?(?: |$)/u.test(normalizeLoose(text).replace(/(?:^| )(?:ما?عملتش|لسه ما ?عملتش|[انه]?عمل (?:ايه|اي))(?= |$)/gu, ' '));
/** «ابعتلك ال سي في»: they offer their CV; they do not ask us to write one. */
export const offersCv = (text: string): boolean => {
  const value = normalizeLoose(text);
  // «ده السي في», «وده ال c.v بتاعي»: said beside a file, or before it.
  if (value.split(' ').length <= 6 && /^و?(?:ده|دا|دي|هذا|اهو|هو) (?:\S+ )?(?:cv|سيفي|سي في|سيره\S*|سيرات\S*|سيرتي)(?: |$)/u.test(value) && !/[?؟]|(?:^| )(?:مش|عايز\S*|عاوز\S*|محتاج\S*|بكام|\S?عدل\S*|\S?عمل\S*)(?: |$)/u.test(value + (/[?؟]/u.test(text) ? '?' : ''))) return true;
  if (/^(?:هو )?(?:ينفع|ممكن) (?:ا?ن?ا?بع(?:ت|ته)?) (?:ال)?(?:cv|سيفي|سي في|سيره\S*|سيرتي)(?: |$)/u.test(value)) return true;
  // «معايا cv», «السي في بتاعي جاهز»: they have one. «معايا cv عايز أعدله» wants work on it.
  if (value.split(' ').length <= 6 && /(?:^| )(?:cv|سيره ذاتيه|سيرتي ذاتيه)(?: |$)/u.test(value) && /(?:^| )(?:معايا|معاي|معايه|عندي|جاهز|جاهزه|موجود|ابعت)(?: |$)/u.test(value)
    && !/(?:^| )(?:و?مش|مفيش|معنديش|عايز\S*|عاوز\S*|محتاج\S*|بكام|كام|تعديل|\S?عدل\S*|\S{0,2}ظبط\S*|\S?عمل\S*|ابعتلي|ابعتولي|ابعتهولي|قديم)(?: |$)/u.test(value)) return true;
  return value.split(' ').length <= 8 && /(?:^| )(?:ابعتلك|ابعتلكم|ابعتلكوا|هبعتلك|ابعت لك|ابعته|ابعتها|هبعت|ممكن ابعت|ابعت)(?: |$)/u.test(value)
    && /(?:^| )(?:ال)?(?:cv|سيفي|سي في|سيره|سيره ذاتيه|سيرتي)(?: |$)/u.test(value) && !/(?:^| )(?:ابعتلي|ابعتولي|ابعتهولي)(?: |$)/u.test(value);
};
const confirm = list('1 · صح · صحيح · مظبوط · مضبوط · تمام · تمام كده · كله صح · صح كده · ايوه · ايوا · اه · نعم · yes · ok · okay · اوك');
const edit = list('2 · عدل · تعديل · عايز اعدل · لا · لاء · لأ · غلط · مش صح · no · لا غلط · لا مش صح · مش مظبوط · لا مش مظبوط · مش مظبوطه · في غلط · فيه غلط · بيانات غلط · كده غلط');
/** The card in their own words (campaign 2026-12-23: «اه صح» and «لا خلاص تمام» were read as corrections and the card came back). */
const cardRight = list('يلا · يلا بينا · يلا تمام · تمام يلا · يلا نبدا · دور · دورلي · اه دور · ايوه دور · تمام دور · تمام دورلي · يلا دور · يلا دورلي · تمام كمل · يلا كمل · مظبوطه · مضبوطه · صحيحه · سليم · سليمه · كلها صح · كلها تمام · كلها مظبوطه · بيانات كلها صح · بيانات كلها تمام · بيانات كلها مظبوطه · كلو تمام · كلو صح · زي الفل · تمام زي الفل · كده زي الفل · صح جدا · تمام جدا · مظبوطه كده · مظبوطه تمام · تمام مظبوطه · اه مظبوطه · ايوه مظبوطه · اه صح · ايوه صح · ايوا صح · نعم صح · اه تمام · ايوه تمام · ايوا تمام · اه مظبوط · ايوه مظبوط · ايوا مظبوط · مظبوط كده · مظبوط تمام · تمام مظبوط · تمام صح · صح تمام · صح كده تمام · لا تمام · لا تمام كده · لا خلاص تمام · خلاص تمام · خلاص كده تمام · قلت صح · تمام يا ريت · تمام ياريت · كله تمام · كله مظبوط · كله تمام كده · بيانات صح · بياناتي صح · بيانات مظبوطه · بيانات تمام · كده صح · كده تمام · كده مظبوط');
const thumbsUp = (text: string): boolean => /^(?:[👍👌✅]\p{Emoji_Modifier}?\uFE0F?)+$/u.test(text.replace(/\s+/gu, ''));
/** The card's own numbered labels only (audit Dec 21: other questions' labels such as «1 فوراً» never confirm). */
const cardLabels = { confirm: list('1 · 1 صح · 1 تمام · 1 صحيح'), edit: list('2 · 2 عدل · 2 تعديل · 2 عايز اعدل · 2 غلط') };
export function cardReply(input: string): 'confirm' | 'edit' | null {
  const text = unglued(input);
  if (negativeMarker.test(text)) return null;
  if (thumbsUp(text)) return 'confirm';
  const value = exactText(text);
  // «موافق» and «واحد» answer «صح؟ ابعت 1 … أو 2» like «1» does (campaign 2026-12-23: the card came back five times).
  return approvalCore(text) !== null && (cardLabels.confirm.includes(value) || exact(text, confirm) || exact(text, cardRight) || value === 'واحد' || yesNo(text) === 'yes') ? 'confirm'
    : cardLabels.edit.includes(value) || exact(text, edit) || /^(?:اتنين|اثنين)$/u.test(value) ? 'edit' : null;
}
/** The master menu uses «تمام», while the profile card's numbered label is «صح». Audit Dec 21: only the master's
 * own labels — «1 أديت الخدمة» / «1 فوراً» (onboarding labels in the shared menu) never approve the CV. */
const masterLabels = { confirm: list('1 · 1 تمام · 1 موافق · 1 صح · موافق'), edit: list('2 · 2 عدل · 2 تعديل · 2 عايز اعدل') };
/** «2عدل / خبرتي ٣ سنين»: the label and the correction in one message. */
export const cardCorrection = (text: string): string =>
  text.replace(/^\s*(?:[2٢۲]\s*)?(?:عدل|تعديل)\s*[/\\:،,.\-\n]+\s*(?=\S)/u, '');
export function masterReply(input: string): 'confirm' | 'edit' | null {
  const text = unglued(input);
  if (negativeMarker.test(text)) return null;
  const value = exactText(text);
  if (approvalCore(text) !== null && (masterLabels.confirm.includes(value) || exact(text, confirm))) return 'confirm';
  return masterLabels.edit.includes(value) || exact(text, edit) ? 'edit' : null;
}
const done = list('1 · خلاص · خلصت · بس كده · بس كدا · كده خلاص · كدا خلاص · خلاص كده · خلاص كدا · تمام · done · بس');
export const collectDone = (text: string): boolean => exact(text, done);

const payment = list('دفعت · حولت · حولتلكم · بعت الفلوس · بعتت الفلوس · ازاي ادفع · ادفع ازاي · طريقه الدفع · طرق الدفع · فودافون كاش · انستاباي · انستا باي · instapay · فيزا · تحويل بنكي · رقم الدفع · الايصال · ايصال');
/** «بعد ما دفعت محدش رد عليا», «لما حولت الفلوس محدش بعتلي حاجة»: they did pay. */
const paidAndWaits = /(?:^| )(?:من ساعه ما|بعد ما|لما|من يوم ما|من وقت ما) (?:\S+ )?(?:دفعت|حولت|سددت)(?= |$).* (?:و|ف)?(?:مش بت?رد\S*|محدش|ماحدش|مفيش (?:حد|رد)|مردتوش|مردتش|ماردتوش|مجاليش|مجليش|موصلنيش|ماوصلنيش|مبعتوش|مبعتليش|لسه)(?= |$)/u;
/** «لو دفعت هشتغل امتى», «لو حولت ومجاليش شغل»: a question about what follows, not a payment. */
export const asksIfPaid = (text: string): boolean => !paidAndWaits.test(normalizeLoose(text)) && /(?:^| )(?:و|ف|ب)?(?:لو|اذا|لما|بعد ما) (?:\S+ )?(?:دفعت|حولت|سددت|اشتركت|بدفع|ادفع|احول)(?= |$)/u.test(normalizeLoose(text))
  // «لو هحوّل أحوّل على رقم إيه» asks for the number; «لو دفعت هتقدملي على كام وظيفة» does not.
  && !/(?:^| )\S{0,2}(?:دفع|حول|سدد)\S*(?: (?:فلوس|مبلغ|لكم|ليكم|لك|ليك))? (?:ازاي|فين|(?:علي )?رقم|علي كام|لمين)(?= |$)/u.test(normalizeLoose(text));
/** «دفعت قبل كده لمكتب واتنصب عليا»: money somebody else took. It asks for trust, never for a receipt. */
export const paidElsewhere = (text: string): boolean => {
  const value = normalizeLoose(text);
  return /(?:^| )(?:و|ف)?(?:دفعت|حولت|اخدوا|خدوا|سحبوا)(?: |$)/u.test(value) && !/(?:^| )(?:ليكم|لكم|ليكو|لكو|عندكم|عندكو|معاكم|معاكو|منكم|منكو|منك|سند|لسند|بسند|لحضرتك\S*)(?: |$)/u.test(value)
    && /(?:^| )(?:و|ف)?(?:ل?مكتب(?! (?:بريد|فوري|جنب\S*|اللي))|ل?مكاتب|لشركه تانيه|لناس|لواحد|لواحده|اتنصب|نصبوا|ضحكوا)(?: |$)/u.test(value);
};
const PAY_METHODS = '(?:فودافون(?: كاش)?|انستا ?باي|انستاباي|instapay|فيزا|محفظه|حساب بنكي|حساب في بنك|بنك)';
/** «معنديش فودافون كاش», «انستا باي مش راضي يفتح»: the same details again are no answer. */
export const methodTrouble = (text: string): boolean => new RegExp(`(?:^| )(?:معنديش|ماعنديش|معييش|معيش|ممعيش|مفيش عندي|مفيش معايا|مش معايا|مش عندي|من غير) (?:\\S+ )?${PAY_METHODS}(?: |$)|(?:^| )${PAY_METHODS} (?:\\S+ ){0,2}(?:مش (?:شغال|راضي|بيفتح|عارف|بيقبل|نافع)\\S*|مبيفتحش|واقف\\S*|عطلان\\S*|بايظ\\S*|مقفول\\S*)(?: |$)`, 'u').test(normalizeLoose(text));
const saysNobodyAnswered = (text: string): boolean => phrase(text, list('فين الرد · فين ردكم · مفيش رد · محدش رد · محدش بيرد · مفيش حد رد'));
/** «محدش رد عليا» about this chat and nothing more: «قدمت في شركات ومحدش رد» is about companies, and a question in the same message comes first. */
export const nobodyAnswered = (text: string): boolean => text.trim().length < 120 && saysNobodyAnswered(text) && paywallIntent(text) === null && routingIntent(text) === null
  && !/(?:^| )(?:و|ف|ب|ل|لل)?(?:[اب]?قدم\S*|تقديم\S*|شرك\S*|اعلان\S*|وظيفه|وظايف|وظائف|مقابله|انترفيو|cv|سيره|ايميل\S*)(?: |$)/u.test(normalizeLoose(text));
const subscribe = list('اشترك · عايز اشترك · عاوز اشترك · عايزه اشترك · هشترك · اشتراك · ازاي اشترك · subscribe · موافق اشترك · اشترك ازاي · تشترك ازاي · ازاي تشترك · نشترك ازاي · ازاي نشترك · بشترك ازاي · ازاي بشترك · اشترك ازي · تشترك ازي · ازي اشترك');
const subscribeActions = subscribe.filter((entry) => entry !== normalizeLoose('اشتراك'));
const prices = list('قيمه الاشتراك · قيمه الاشتراك كام · ثمن الاشتراك · بكام · بكم · السعر · الاسعار · ادفع كام · هيكلفني كام · سعر الاشتراك · كام الاشتراك · الاشتراك بكام · الاشتراك كام · الاشنراك كام · والاشتراك كام · والاشنراك كام · هدفع كام · سعر الباقة · كام سعر الباقة · سعر الباقه · رسوم اشتراك · رسوم الاشتراك · تكلفه · price · how much');
const how = list('ازاي · ازي · بيشتغل ازاي · بتشتغل ازاي · ازاي بيشتغل · بتقدم ازاي · ازاي بتقدموا · يعني ايه · ايه هو سند · ايه سند · how does it work');
const courtesy = list('اشكرك · اشكركم · جزاك الله خير · جزاكم الله خير · جزاك الله كل خير · جزاكم الله كل خير · جزاك الله خيرا · جزاكم الله خيرا · ربنا يبارك فيك · ربنا يبارك فيكم · متشكرين · الف شكر ليك · تمام شكرا جزيلا · شكرا · تمام شكرا · ماشي شكرا · اوك شكرا · طيب شكرا · شكرا ليك · شكرا لحضرتك · شكرا جزيلا · الف شكر · متشكر · متشكره · تسلم · تسلمي · تسلم ايدك · ربنا يخليك · ربنا يباركلك · ربنا يكرمك · تمام · تمام كده · اوك · ok · okay · حاضر · ماشي · طيب · طيب تمام · تمام طيب · طيب ماشي · تمام ماشي · ماشي تمام');
const courtesyEmoji = new Set(['👍', '🙏', '❤️', '👌', '✅']);
/** Address and blessing words that may follow a thank-you («شكرا يا باشا ربنا يكرمك», live test Dec 21). */
const courtesyTail = list('يا باشا · يا باشمهندس · يا بشمهندس · يا كبير · يا غالي · يا حبيبي · يا فندم · ربنا يكرمك · ربنا يخليك'
  + ' · لحضراتكم · لحضرتك · لحضرتكم · لكم · ليكم · لك · ليك · يا سند · جزيلا · كتير · ربنا يباركلك · ربنا يسعدك · تسلم · تسلم ايدك · جدا · اوي · قوي · يا رب');
export const isCourtesy = (text: string): boolean => {
  if (courtesyEmoji.has(text.trim()) || thumbsUp(text) || exact(text, courtesy)) return true;
  let value = exactText(text), previous: string;
  do {
    previous = value;
    for (const tail of courtesyTail) if (value.endsWith(` ${tail}`)) value = value.slice(0, -tail.length).trim();
  } while (value !== previous);
  return value !== exactText(text) && exact(value, courtesy);
};
const acknowledgement = list('تمام · ماشي · اوك · ok · حاضر · طيب · طيب تمام · تمام طيب · طيب ماشي · تمام ماشي · ماشي تمام');
export const isAcknowledgement = (text: string): boolean => exact(text, acknowledgement) || thumbsUp(text);
const cvEditVerbRe = /^(?:و|ف)?(?:اعدل|عدل|عدلي|اعدلي|اعدللي|نعدل|تعدل|تعدلي|تعدللي|يتعدل|اغير|نغير|تغير|تغيري|صحح|اصحح|نصحح|تصحح)(?:ه|ها|هم|لي)?$|^(?:و|ف|ل|ب)?(?:تعديل|تغيير|تصحيح)(?:ه|ها|ات)?$/u;
const cvEditObjectRe = /^(?:و|ف|ب|ل|ك|بال|وال|فال|كال|لل)?(?:(?:ال)?cv|سيره|سيرتي|ملف|ملفي|بيانات|بياناتي)$/u;
const cvEditAttachedSiFiRe = /(?:^|\s)(?:ب|ل|و|ف)?(?:ال)?سي\s*في(?:\s|$)/u;
const cvEditNegation = list('مش عايز · مش عاوز · مش محتاج · بلاش');
export function cvEditRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length >= 120 || negativeMarker.test(trimmed)) return false;
  if (phrase(trimmed, cvEditNegation)) return false;
  const tokens = addTokens(trimmed);
  const loose = tokens.join(' ');
  const hasVerb = tokens.some((t) => cvEditVerbRe.test(t) || editOrDeleteVerbRe.test(t) || addVerbRe.test(t));
  const hasObject = tokens.some((t) => cvEditObjectRe.test(t) || sectionForToken(t) || correctionField(t)) || cvEditAttachedSiFiRe.test(loose);
  return hasVerb && hasObject || correctionIntentOnly(text) !== null;
}

export type AddGuideSection = 'contact' | 'experience' | 'course' | 'activity' | 'certification' | 'skill' | 'education' | 'project' | 'language' | 'generic';

// Egyptian object suffixes still describe intent, not the missing section's facts.
const addVerbRe = /^(?:و|ف)?(?:اضيف|ضيف|نضيف|تضيف|هضيف|بضيف|اضيفلي|ضيفلي|تضيفلي|اضافه|زود|ازود|نزود|تزود|هزود|زودلي|ازودلي|تزودلي|حط|احط|نحط|تحط|هحط|حطلي|احطلي|تحطلي|add)(?:ه|ها|هم)?$/u;
const addSectionAliases: readonly (readonly [AddGuideSection, readonly string[]])[] = [
  ['contact', ['ايميل', 'ايميلي', 'الايميل', 'البريد', 'email', 'mail', 'الرقم', 'رقمي', 'التليفون', 'الموبايل', 'phone', 'mobile', 'التواصل']],
  ['experience', ['خبره', 'خبرات', 'خبرتي', 'خبراتي', 'شغل', 'شغلي', 'شغلانه', 'وظيفه', 'وظايف', 'وظيفتي', 'عمل', 'عملي', 'experience', 'experiences', 'job', 'jobs', 'work']],
  ['course', ['دوره', 'دورات', 'دورتي', 'كورس', 'كورسات', 'كورسي', 'course', 'courses']],
  ['activity', ['نشاط', 'انشطه', 'عضويه', 'عضويات', 'تطوع', 'سفير', 'activity', 'activities', 'ambassador', 'membership', 'memberships', 'volunteer', 'volunteering']],
  ['certification', ['شهاده', 'شهادات', 'شهادتي', 'certificate', 'certificates', 'certification', 'certifications']],
  ['skill', ['مهاره', 'مهارات', 'مهارتي', 'مهاراتي', 'skill', 'skills']],
  ['education', ['تعليم', 'تعليمي', 'دراسه', 'دراستي', 'موهل', 'موهلات', 'موهلي', 'جامعه', 'كليه', 'education', 'degree', 'degrees']],
  ['project', ['مشروع', 'مشاريع', 'مشروعات', 'مشروعي', 'project', 'projects']],
  ['language', ['لغه', 'لغات', 'لغتي', 'language', 'languages']],
  ['generic', ['حاجه', 'معلومه', 'معلومات', 'بيانات', 'بند', 'شي', 'item', 'section', 'info', 'details', 'something']],
];
const addSectionLookup = new Map<string, AddGuideSection>(
  addSectionAliases.flatMap(([section, words]) => words.map(w => [normalizeLoose(w), section] as const)),
);
const addFillers = new Set([
  'عاوز', 'عايز', 'عاوزه', 'عايزه', 'محتاج', 'محتاجه', 'ابغي', 'نفسي', 'حابب', 'حابه',
  'ممكن', 'ياريت', 'يا', 'ريت', 'فندم', 'لو', 'سمحت', 'سمحتي', 'من', 'فضلك',
  'جديد', 'جديده', 'حديث', 'حديثه', 'recent', 'تاني', 'تانيه', 'اخر', 'اخري', 'اضافي', 'اضافيه', 'سابق', 'سابقه', 'قديم', 'قديمه',
  'عمليه', 'تدريبيه', 'شخصيه', 'انا', 'اني', 'لي', 'ليا', 'عندي', 'علي', 'في', 'عن', 'ال',
  'ده', 'دي', 'دول', 'كمان', 'برضو', 'برضه', 'بس', 'هنا', 'دلوقتي', 'بقي',
  'cv', 'سيره', 'ذاتيه', 'سيرتي', 'ملف', 'ملفي', 'بتاعي', 'بتاعتي',
  'i', 'want', 'to', 'need', 'can', 'would', 'like', 'please', 'a', 'an', 'the', 'my', 'new', 'another', 'more', 'in', 'on', 'for',
]);
const editOrDeleteVerbRe = /^(?:و|ف)?(?:غير|اغير|نغير|تغير|تغيير|عدل|اعدل|نعدل|تعدل|تعديل|صحح|اصحح|تصحيح|بدل|ابدل|امسح|مسح|احذف|حذف|شيل|اشيل|الغي|الغاء|change|edit|replace|update|fix|delete|remove)$/u;
const isAddFiller = (token: string): boolean => addFillers.has(token)
  || /^[وف]/u.test(token) && addFillers.has(token.slice(1));

function addTokens(text: string): string[] {
  return normalizeLoose(text)
    .replace(/(^|\s)(?:ب|ل|و|ف)?(?:ال)?سي\s*في(?=\s|$)/g, '$1cv')
    .replace(/(^|\s)(?:بال|لل|ال)cv(?=\s|$)/g, '$1cv')
    .replace(/(^|\s)ال\s+cv(\s|$)/g, '$1cv$2')
    .split(' ')
    .filter(Boolean)
    .map(token => (francoTokens[token] ?? token));
}
const francoTokens: Readonly<Record<string, string>> = { '3ayez': 'عايز', '3awz': 'عاوز', 'a3adel': 'اعدل', 'a8ayar': 'اغير', el: 'ال' };

function sectionForToken(token: string): AddGuideSection | null {
  return addSectionLookup.get(token)
    ?? (/^[وف]/.test(token) ? addSectionLookup.get(token.slice(1)) ?? null : null);
}

/** True when the customer expressed only an intent to add a CV section without supplying substance. */
export function addIntentOnly(text: string): AddGuideSection | null {
  const trimmed = text.trim();
  if (!trimmed || negativeMarker.test(trimmed)) return null;
  if (phrase(trimmed, cvEditNegation)) return null;
  const tokens = addTokens(stripExperienceReorder(trimmed).rest);
  if (!tokens.length || tokens.length > 40 || tokens.some(t => /\d/.test(t))) return null;
  if (tokens.some(t => addVerbRe.test(t)) && tokens.some(t => sectionForToken(t) === 'contact') && !/@/u.test(trimmed)) return 'contact';
  let hasVerb = false;
  let section: AddGuideSection | null = null;
  for (const token of tokens) {
    if (addVerbRe.test(token)) { hasVerb = true; continue; }
    const matched = sectionForToken(token);
    if (matched) {
      if (!section || matched === 'contact' || (section === 'generic' && matched !== 'generic')) section = matched;
      continue;
    }
    if (!isAddFiller(token)) return null;
  }
  return hasVerb ? section ?? 'generic' : null;
}

/** A section name with placeholders still supplies no facts, even after an edit question. */
export function bareSectionIntentOnly(text: string): AddGuideSection | null {
  if (negativeMarker.test(text)) return null;
  const tokens = addTokens(text);
  let section: AddGuideSection | null = null;
  for (const token of tokens) {
    const matched = sectionForToken(token);
    if (matched) { if (!section || matched === 'contact' || section === 'generic') section = matched; }
    else if (!isAddFiller(token)) return null;
  }
  return section;
}

/** A command plus a section/field is a question, not the replacement value or a named deletion target. */
export function correctionIntentOnly(text: string): AddGuideSection | null {
  const add = addIntentOnly(text);
  if (add) return add;
  if (negativeMarker.test(text) || phrase(text, cvEditNegation)) return null;
  const tokens = addTokens(text);
  if (!tokens.length || tokens.length > 40) return null;
  if (!tokens.some(t => editOrDeleteVerbRe.test(t) || cvEditVerbRe.test(t)) && !tokens.some(t => sectionForToken(t) || correctionField(t))) return null;
  return tokens.every(t => editOrDeleteVerbRe.test(t) || cvEditVerbRe.test(t) || isAddFiller(t) || sectionForToken(t) || correctionField(t) || cvEditObjectRe.test(t)) ? 'generic' : null;
}
const correctionFields = new Set(list('تاريخ · تواريخ · اسم · اسمي · مسمي · وظيفي · رقم · تليفون · تليفوني · تلفون · موبايل · موبايلي · ايميل · ايميلي · عنوان · عنواني · صوره · صورتي · date · name · title · phone · email'));
function correctionField(token: string): boolean {
  return correctionFields.has(token) || correctionFields.has(token.replace(/^(?:[وفبل]?ال)/u, ''));
}

/** Detects which section guide to show when an ADD correction (or placeholder item) failed. */
export function addSectionHint(text: string): AddGuideSection | null {
  const trimmed = text.trim();
  if (!trimmed || negativeMarker.test(trimmed) || phrase(trimmed, cvEditNegation)) return null;
  const tokens = addTokens(trimmed);
  if (!tokens.length) return null;
  const hasVerb = tokens.some(t => addVerbRe.test(t));
  if (hasVerb) {
    let section: AddGuideSection | null = null;
    for (const token of tokens) {
      const matched = sectionForToken(token);
      if (matched && (!section || matched === 'contact' || (section === 'generic' && matched !== 'generic'))) section = matched;
    }
    return section ?? 'generic';
  }
  if (/\d/.test(normalizeDigits(trimmed)) || tokens.length > 4 || tokens.some(t => editOrDeleteVerbRe.test(t))) return null;
  let section: AddGuideSection | null = null;
  for (const token of tokens) {
    const matched = sectionForToken(token);
    if (matched) {
      if (!section || (section === 'generic' && matched !== 'generic')) section = matched;
      continue;
    }
    if (!isAddFiller(token)) return null;
  }
  return section && section !== 'generic' ? section : null;
}

/** A failed add gets a format guide only when it names exactly one section and no other edit. */
export function failedAddSectionHint(text: string): AddGuideSection | null {
  const tokens = addTokens(text);
  if (!tokens.some(t => addVerbRe.test(t))
    || tokens.some(t => editOrDeleteVerbRe.test(t) || cvEditVerbRe.test(t))) return null;
  const sections = new Set(tokens.map(sectionForToken).filter((s): s is AddGuideSection => s !== null));
  return sections.size === 1 ? addSectionHint(text) : null;
}

const customerPaymentSpeech = list('دفعت · حولت · حولتلكم · بعت الفلوس · بعتت الفلوس · ازاي ادفع · ادفع ازاي · طريقه الدفع · طرق الدفع · محدش رد · محدش بيرد · مفيش حد رد · ليه محدش بيرد · رقم الدفع');
/** V4 inside a job post (final test, Dec 16): a short line in the customer's own voice about paying or subscribing
 * («دفعت», «اشترك», «ازاي ادفع») keeps the human route. Payment words that belong to the post («فودافون كاش»,
 * «فيزا», «رسوم … تتدفع») do not, so the post is screened and a fee request is refused. */
export function customerPaymentLine(text: string): boolean {
  return text.split(/\r?\n/u).some(line => {
    const l = line.trim();
    return !!l && l.length < 80 && (paymentClaim(l) || phrase(l, customerPaymentSpeech) || phrase(l, subscribeActions));
  });
}
/** `subscriber`: from somebody who paid, «محدش رد» is a call for the team; before that it asks for an answer, not for the payment details. */
export function paywallIntent(text: string, subscriber = false): 'status' | 'subscribe' | 'price' | 'how' | 'payment' | 'courtesy' | null {
  // Active V4 checks every text, including long forwards; intake callers apply their own bounds.
  if (paymentClaim(text)) return 'payment';
  if (subscriptionStatusQuestion(text)) return 'status';
  if (phrase(text, payment) || subscriber && saysNobodyAnswered(text)) return 'payment';
  const price = phrase(text, prices) || exact(text, barePrice);
  if (!price && subscriptionQuestion(text)) return 'how';
  // The noun in «سعر الاشتراك» is a price question, not a request to subscribe.
  if (phrase(text, subscribe) && (!price || phrase(text, subscribeActions)) && !withoutSubscription(text)) return 'subscribe';
  if (price) return 'price';
  if (phrase(text, how)) return 'how';
  return isCourtesy(text) ? 'courtesy' : null;
}

/** «ممكن اعرف يعني ايه اشتراك», «الاشتراك ده ايه بقى بفلوس يعني» (campaign 2026-12-22: both were sent to the payment team). */
export const subscriptionQuestion = (text: string): boolean => {
  const value = normalizeLoose(text);
  return value.split(' ').length <= 10 && /(?:^| )(?:و|ب)?(?:ال)?اشتراك(?: |$)/u.test(value) && !phrase(text, subscribeActions)
    && /(?:^| )(?:يعني|ايه|اي|ليه|بفلوس|مجاني|تفاصيل|اعرف|بيقدم|بتقدم|فايده|فايدته|يشمل|بيشمل)(?: |$)/u.test(value);
};
export const subscriptionStatusQuestion = (text: string): boolean => text.length < 160 && phrase(text,
  list('اشتركت ولا لسه · كده اشتركت · اتفعل · الاشتراك اتفعل · انا مشترك'));
const talk = list('انا · هو · هي · طيب · طب · تمام · ماشي · بس · يعني · لو · سمحت · ممكن · اعرف · عايز · عاوز · عايزه · عاوزه · محتاج · حابب · حابه · يا · فندم · باشا · ده · دي · دلوقتي · معاكم · معاكو · في · سند · خلاص · ان · شاء · الله · اه · ايوه · باقه · خدمه · كام · من · فضلك');
const onlyWordsOf = (entries: readonly string[]) => { const words = new Set([...talk, ...entries.flatMap(entry => entry.split(' '))]);
  return (text: string): boolean => normalizeLoose(text).split(' ').filter(Boolean).every(word => words.has(word)); };
const priceWords = onlyWordsOf(prices), subscribeWords = onlyWordsOf(subscribeActions);
/** «بكام الاشتراك» and «عايز اشترك» have one fixed answer. «السعر عالي ليه» and «اشترك ايه؟» use the same words to say something else. */
export const plainRequest = (text: string, intent: 'price' | 'subscribe'): boolean => intent === 'price' ? priceWords(text) || exact(text, barePrice) : subscribeWords(text) && !/[?؟]/u.test(text);
const planWords = new Set(list('انا · عايز · عاوز · عايزه · عاوزه · ممكن · تمام · خلاص · ماشي · اوك · ok · حابب · حابه · هختار · اختار · اخترت · اشترك · هشترك · نبدا · ابدا · هبدا · خليها · خليني · نخليها · خلينا · في · علي · من · ل · ب · لمده · هاخد · اخد · ناخد · باقه · نظام · اشتراك · عرض · اختيار · رقم · نمره · اللي · بتاع · بتاعت · واحد · بس · طيب · طب · كامل · جنيه · جرب · اجرب · نجرب · هجرب · اول · كده · ده · دي · لو · سمحت · يا · باشا · فندم · ان · شاء · الله · اه · ايوه · موافق'));
/** What they picked at the offer: «1», «أسبوع», «عايز الشهر», «أبو 250». Only words that belong to choosing — a question or anything else is null. `numbered` = the
 * two options were the last thing on their screen, so a bare digit is one of them. */
export function planChoice(text: string, prices: { trial: number; month: number | null }, numbered: boolean): 'trial' | 'month' | null {
  if (text.length > 60 || /[?؟]/u.test(text) || negativeMarker.test(text)) return null;
  const said = new Set<'trial' | 'month'>();
  let digit: 'trial' | 'month' | null = null;
  const tokens = normalizeLoose(text).split(' ').filter(Boolean);
  // normalizeLoose drops the article, and only with it is the word one of the two: «عايز أشترك تاني» is again, «عايز أرخص» is a price.
  const ordinal = /(?:^|\s)ال(?:[أا]ول|[أا]رخص|تاني|ثاني)/u.test(text);
  // «واحد», «رقم واحد», «التانية», and «أجرّب» for the week that is sold as a try. A digit in words means the same as the digit.
  if (/^(?:(?:رقم|نمره|اختار|هختار|عايز|عاوز|عايزه|عاوزه) )?(?:واحد|واحده)$/u.test(tokens.join(' '))) digit = 'trial';
  for (const raw of tokens) {
    const token = raw.replace(/^(?:و|ب|ل|لل|بال|ابو|ام)(?=\d|اسبوع|شهر|تجرب)/u, '');
    if (/^(?:اسبوع|اسبوعي|تجربه|تجريبي)$/u.test(token) || token === String(prices.trial)) said.add('trial');
    else if (/^(?:شهر|شهري)$/u.test(token) || token === String(prices.month)) { if (prices.month === null) return null; said.add('month'); }
    else if (token === '1' || token === '2') digit = token === '1' ? 'trial' : 'month';
    else if (ordinal && /^(?:اولي|اولاني|ارخص)$/u.test(token) || ordinal && token === 'اول' && tokens.at(-1) === raw) digit ??= 'trial';
    else if (ordinal && /^(?:تاني|تانيه|ثاني|ثانيه)$/u.test(token) || /^(?:اتنين|اثنين)$/u.test(token)) digit ??= 'month';
    else if (!planWords.has(token) && !['ابو', 'ام'].includes(token)) return null;
  }
  if (said.size) return said.size > 1 || digit && !said.has(digit) ? null : [...said][0];
  if (!digit && tokens.some(token => /^(?:[هن]?جرب|اجرب)$/u.test(token))) digit = 'trial';
  return numbered && digit && (digit === 'trial' || prices.month !== null) ? digit : null;
}
/** «من 10 دقايق», «الساعة 11», «يوم 22». */
const CLOCK = /(?:الساع[هة]|يوم)\s*\d+(?:[:.]\d+)?|\d+\s*(?:دقيق|دقايق|دقائق|ساع|يوم(?!\s*\d)|ايام|أيام)\p{L}*/gu;
/** The sum in «حولت 900 جنيه». A phone, a reference number or a time is no sum. */
export const claimedAmount = (text: string): number | null => {
  const value = normalizeDigits(text).replace(/(?<!\d)(\d{2,5})[.,٫]0{1,2}(?!\d)/gu, '$1');
  const one = (found: string[]): number | null => { const sums = new Set(found.map(Number)); return sums.size === 1 ? [...sums][0] : null; };
  const priced = [...value.matchAll(/(?<!\d)(\d{2,5}) ?(?:جنيه|جنية|ج(?!\p{L})|egp|le(?!\p{L}))/giu)].map(([, n]) => n);
  if (priced.length) return one(priced);
  return one(value.replace(TRANSFER_REFERENCE, ' ').replace(CLOCK, ' ').match(/(?<!\d)\d{2,5}(?!\d)/gu) ?? []);
};
const methodWords = new Set(list('انا · عايز · عاوز · عايزه · هدفع · ادفع · هحول · احول · حول · في · علي · من · عن · طريق · ب · تمام · ماشي · خلاص · رقم · ده · دي · فودافون · كاش · انستاباي · انستا · باي · instapay · insta · pay · فيزا · visa · ماستر · كارد · بنك · بنكي · تحويل · حساب · محفظه'));
const methodName = /^(?:ب|ال)?(?:فودافون|فودا?ف?و?ن|كاش|انستاباي|انستا|instapay|insta|فيزا|visa|ماستر|بنكي|بنك|محفظه)$/u;
/** One of the payment methods in the message above it («2», «فودافون كاش», «هحوّل انستا باي»), not a question about it. */
export function paymentMethodPick(text: string): boolean {
  if (text.length > 60 || /[?؟]/u.test(text) || negativeMarker.test(text)) return false;
  const tokens = normalizeLoose(text).split(' ').filter(Boolean);
  return tokens.length === 1 && /^[1-4]$/u.test(tokens[0])
    || tokens.some(token => methodName.test(token)) && tokens.every(token => methodWords.has(token) || methodName.test(token) || /^[1-4]$/u.test(token));
}
const METHOD_NAMES: readonly [PaymentMethodId, RegExp][] = [
  ['instapay', /^(?:ب|ال|بال)?(?:انستا\p{L}*|instapay|insta)$/u], ['card', /^(?:ب|ال|بال)?(?:فيزا|visa|ماستر\p{L}*|mastercard|master|كارت|card|بطاقه)$/u],
  ['bank', /^(?:ب|ال|بال)?(?:بنك|بنكي|بنكيه|bank)$/u], ['vodafone_cash', /^(?:ب|ال|بال)?(?:فودافون|فودا?ف?و?ن|vodafone?|كاش|cash|محفظه)$/u]];
/** The one way to pay a message names. Two of them, or a no, name none: they need the list. */
export function namedMethod(text: string): PaymentMethodId | null {
  const words = normalizeLoose(text);
  if (negativeMarker.test(text) || /(?:^| )و?(?:مش|لا|غير|بلاش|بدل|م\S{2,}ش)(?= |$)/u.test(words)) return null;
  const found = new Set(words.split(' ').flatMap(token => METHOD_NAMES.find(([, name]) => name.test(token.replace(/^و(?=ف|انس)/u, '')))?.[0] ?? []));
  return found.size === 1 ? [...found][0] : null;
}
/** Paying, and right after it the way: «عايز ادفع انستا», «اشترك بفودافون كاش», «رقم المحفظة». «شغال في بنك وعايز اشترك» is about their life. */
const PAYS_BY = /(?:^| )و?(?:[هحانيبت]{0,2}(?:دفع|حول|شترك)|(?:ال)?(?:دفع|تحويل|اشتراك|رقم|حساب))\p{L}{0,3}(?: (?:علي|من|عن|طريق|في|ب|رقم|حساب|الفلوس|المبلغ))* (\S+)/gu;
export function paysBy(text: string): PaymentMethodId | null {
  const picked = pickedMethod(text);
  if (typeof picked === 'string') return picked;
  const named = namedMethod(text), name = METHOD_NAMES.find(([id]) => id === named)?.[1];
  return name && [...normalizeLoose(text).matchAll(PAYS_BY)].some(([, word]) => name.test(word)) ? named : null;
}
const pickFillers = new Set(list('خليها · خليه · يبقي · افضل · احسن · اسهل · طيب · اوك · ok · لو · سمحت · سمحتي · من · فضلك · يا · باشا · فندم · ريس · استاذ · يافندم · او · شهر · كامل · اسبوع · تجربه · جنيه · كارت'));
const METHOD_NUMBERS: Record<string, string> = { واحد: '1', واحده: '1', اتنين: '2', اثنين: '2', تلاته: '3', ثلاثه: '3', اربعه: '4' };
/** Alone in the message only: «عايز طريقة تانية» asks for another one. */
const METHOD_ORDINALS: Record<string, string> = { اولي: '1', اولاني: '1', تانيه: '2', ثانيه: '2', تالته: '3', ثالثه: '3', رابعه: '4' };
/** The period inside a longer message about paying: «هدفع الشهر فودافون», «هحول 900 انستا». «هدفع اول الشهر», «بعد اسبوع» say when, not which. */
export function planNamed(text: string, prices: { trial: number; month: number | null }): 'trial' | 'month' | null {
  if (/[?؟]/u.test(text) || negativeMarker.test(text)) return null;
  const words = normalizeLoose(text);
  if (/(?:^| )(?:في )?(?:اول|اخر|اواخر|اوايل|بعد|كمان|خلال|نص|قبل|نهايه|بدايه|كل)(?: ال)? ?(?:ال)?(?:شهر|اسبوع)|(?:شهر|اسبوع) (?:ال)?(?:جاي|جي|جايه|قادم|ده|دا|بعد)(?= |$)/u.test(words)) return null;
  const said = new Set(words.split(' ').flatMap(raw => { const token = raw.replace(/^(?:و|ب|ل|لل|بال)(?=\d|اسبوع|شهر|تجرب)/u, '');
    return /^(?:اسبوع|اسبوعي|تجربه)$/u.test(token) || token === String(prices.trial) ? ['trial' as const] : prices.month !== null && (/^(?:شهر|شهري)$/u.test(token) || token === String(prices.month)) ? ['month' as const] : []; }));
  return said.size === 1 ? [...said][0] : null;
}
/** One account is on their screen and they want another: «في طريقة تانية؟», «معنديش انستا», «طرق الدفع ايه». */
export function wantsOtherMethod(text: string): boolean {
  const words = normalizeLoose(text);
  return text.length <= 60 && (/(?:^| )(?:\S*طريقه|وسيله) (?:دفع |للدفع )?(?:تانيه|ثانيه|اخري|غير)|(?:^| )(?:طرق|وسايل) (?:ال)?(?:دفع|تانيه)/u.test(words)
    || /(?:^| )(?:معنديش|ماعنديش|معيش|مامعيش|مش عندي|مش معايا|مبستخدمش|مش بستخدم|غير|بدل) /u.test(words) && words.split(' ').some(token => METHOD_NAMES.some(([, name]) => name.test(token))));
}
/** Their choice from the numbered list: «2», «رقم ٢», «فودافون كاش», «هحوّل انستا باي». */
export function pickedMethod(text: string): number | PaymentMethodId | null {
  if (text.length > 60 || /[?؟]/u.test(text) || negativeMarker.test(text)) return null;
  const tokens = normalizeLoose(text).split(' ').map(token => token.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).map((token, _, all) => METHOD_NUMBERS[token] ?? (all.length === 1 ? METHOD_ORDINALS[token] : undefined) ?? token);
  const digits = tokens.filter(token => /^[1-9]$/u.test(token));
  if (!tokens.every(token => methodWords.has(token) || pickFillers.has(token) || /^(?:[1-9]|\d{3,4})$/u.test(token) || METHOD_NAMES.some(([, name]) => name.test(token)))) return null;
  return namedMethod(text) ?? (digits.length === 1 && !tokens.some(token => METHOD_NAMES.some(([, name]) => name.test(token))) ? Number(digits[0]) : null);
}
/** «هدفع فودافون كاش وابعتلك», «هحوّل بكرة ان شاء الله»: a promise, with the payment details already on their screen. Campaign 2026-12-23: a chief
 * accountant who wrote it was told «اكتب بكام للسعر». «هدفع لما أشتغل» has a condition and is not one. */
export function promisesPayment(text: string): boolean {
  if (text.length > 80 || /[?؟]/u.test(text) || negativeMarker.test(text)) return false;
  const tokens = normalizeLoose(text).split(' ').map(t => /^و(?=[هحا]?ا?[بدح])/u.test(t) ? t.slice(1) : t).filter(Boolean);
  return tokens.some(t => /^[هح](?:ا?دفع|ا?حول|ا?بعت)(?:ل?ك|ل?كم|ه|ها|هم|لك|لكم)?$/u.test(t)) && tokens.every(t => pledgeWords.has(t) || methodWords.has(t) || methodName.test(t)
    || /^[هح]?ا?(?:دفع|حول|بعت)(?:ل?ك|ل?كم|ه|ها|هم|لك|لكم)?$/u.test(t) || /^[0-9]{3}$/u.test(t));
}
const pledgeWords = new Set(list('حاضر · اوك · ok · طيب · طب · دلوقتي · دلوقت · حالا · بكره · النهارده · انهارده · بليل · الصبح · ساعه · شويه · كمان · بعد · ان · شاء · الله · و · فلوس · مبلغ · جنيه · ليك · ليكم · لحضرتك · حضرتك · صوره · ايصال · وصل · سكرين · اسكرين · لقطه · تحويل · اسبوع · شهر · اشتراك · يا · باشا · فندم · ايوه · اه'));
/** «يلا نبدأ», «ايوه عايز»: they want to start, whatever was said last. Not «ابدا» alone: it is also «أبداً». */
export const startsNow = (text: string): boolean => exact(text, list('بدا · تمام بدا · يلا نبدا · نبدا · تمام نبدا · ماشي نبدا · خلينا نبدا · عايز ابدا · عاوز ابدا · عايزه ابدا · عاوزه ابدا · حابب ابدا · حابه ابدا · انا عايز ابدا · انا عايزه ابدا · تمام عايز ابدا · ماشي عايزه ابدا · ماشي عايز ابدا · ايوه عايز · ايوه عايزه · اه عايز · اه عايزه · ايوه ابدا · اه ابدا · ايوه نبدا · جاهز · انا جاهز · جاهزه · توكلنا علي الله · علي بركه الله · نبدا علي بركه الله'))
  || /^\s*[أا]بد[أئ]\s*[.!]*\s*$/u.test(text);
/** Where or how to send the money, in the words people use at the offer. */
export const asksWhereToPay = (text: string): boolean => text.length < 80 && (/^(?:(?:هو|طب|طيب|بس|يعني|و) )*دفع (?:ازا\S*|ازي|فين|بايه|عن طريق ايه)$/u.test(normalizeLoose(text)) || exact(text, list('عايز ادفع · عاوز ادفع · عايزه ادفع · عاوزه ادفع · حابب ادفع · حابه ادفع · جاهز ادفع · جاهز للدفع · موافق ادفع · هدفع · انا هدفع · تمام هدفع · ماشي هدفع · طيب هدفع · خلاص هدفع · هدفع دلوقتي · هحول · هحول دلوقتي · تمام هحول · عايز احول · عاوز احول · عايزه احول · عاوزه احول · ابعت الرقم · ابعتلي الرقم · ابعتولي الرقم · هات الرقم · الرقم فين · فين الرقم · الرقم كام'))
  || phrase(text, list('احولك ازاي · احولكم ازاي · احولكو ازاي · ازاي احولك · ازاي احولكم · ادفعلك ازاي · ادفعلكم ازاي · ازاي ادفعلك · ازاي ادفعلكم · ازاي احول · احول ازاي · هحول ازاي · احول علي كام · هحول علي كام · احول علي رقم · هحول علي رقم · احول فين · هحول فين · ادفع فين · هدفع فين · هدفع ازاي · الدفع ازاي · الدفع فين · احول علي ايه · دفع بيكون ازاي · دفع يكون ازاي · بيدفع ازاي · ابعت الفلوس فين · هبعت الفلوس فين · ابعت الفلوس ازاي · رقم المحفظه · رقم التحويل · رقم الدفع · الرقم اللي هحول عليه · رقم فودافون كاش · احول لمين')));
/** «الرقم لو سمحت», «الرقم اللي أبعت عليه»: with one account on their screen it asks for that account. A number to call somebody on is not in these words. */
const numberWords = new Set(list('رقم · عنوان · لو · سمحت · سمحتي · سمحتم · من · فضلك · اللي · ابعت · هبعت · ابعته · احول · هحول · احوله · ادفع · هدفع · عليه · عليها · علي · له · ليه · فين · كام · ايه · انهي · هو · ده · دا · طيب · طب · تمام · ماشي · تاني · ممكن · عايز · عاوز · عايزه · عاوزه · محتاج · محتاجه · ابعتلي · ابعتيلي · ابعتولي · ابعتهولي · هات · هاتي · يا · فندم · باشا · بتاع · فلوس · مبلغ · تحويل · دفع · مش · لاقي · لاقيه · ظاهر · شايف · شايفه · مفيش · فيه · في · بس · انا · و'));
export function asksTheNumber(text: string): boolean {
  const tokens = normalizeLoose(text).replace(/[^\p{L}\p{N} ]/gu, ' ').split(' ').filter(Boolean);
  return text.length <= 60 && tokens.some(token => token === 'رقم' || token === 'عنوان') && tokens.every(token => numberWords.has(token));
}
export const asksHowToPay = (text: string): boolean => phrase(text, list('ادفع ازاي · ازاي ادفع · طرق الدفع · طريقه الدفع'));
/** Someone who says they want to die gets a person and the mental health line, never a job or a price (tested 2026-12-23). */
/** «في سن معين؟», «السن 51», «عندي ٤٥ ودبلوم»: nobody told them whether their age is a problem. Years of work are not an age. */
const speaksOfAge = (value: string): boolean => !/(?:^| )(?:و|ب)?(?:خبره|خبرتي|بقالي|اشتغلت|بشتغل|شغال|شغاله)(?: |$)/u.test(value)
  && /(?:^| )(?:و|ب|بس )?(?:ال)?(?:سن|سني|عمر|عمري|سنه|عمره|عمرها|سنها) (?:هو |فوق |حوالي |كبير|معين|محدد|مطلوب|كام|\d{2}(?!\d))|(?:^| )(?:شرط|حد|لازم|في|فيه|مشكله في) (?:ال)?(?:سن|عمر)(?= |$)|(?:^| )(?:حد|اقصي|ادني) (?:\S+ )?(?:لل|ل)?(?:سن|عمر)(?= |$)|^(?:(?:انا|و|بس|حضرتك) )*(?:عندي )?(?:1[89]|[2-7]\d) ?(?:سنه|سنع|عام|سن)(?: (?:بس|وعايز شغل|يا فندم))?$|(?:^| )و?عندي (?:1[89]|[2-7]\d)(?: ?(?:سنه|عام|سن)(?= |$)|(?=$| (?:و\S*|بس|ينفع|عايز\S*|عاوز\S*)(?: |$)))/u.test(value);
/** «من ٣ الى ١١ مساء», «شغل 8 ساعات», «بارت تايم»: the hours they can work. */
const speaksOfHours = (value: string): boolean => !/(?:^| )(?:ال)?(?:مرتب\S*|راتب|قبض|خبره|خبرتي|سنين|سنوات|الف|جنيه|سن|عمر|\S{0,2}كلم\S*|\S{0,3}ارد|\S?رجع\S*|\S?ابعت\S*|\S?اتصل\S*)(?= |$)/u.test(value) && /(?:^| )\d{1,2} ?(?:ساعات|ساعه|سعات|سعه)(?= |$)|(?:^| )من (?:ساعه )?\d{1,2} ?(?:ص|م|صباحا|مسا)? ?(?:ل|لل|الي|الى|لحد|لغايه|حتي) ?\d{1,2}(?= |$)|(?:^| )(?:شغل|دوام|وظيفه|شيفت) (?:اضافي|مسائي|صباحي|ليلي|جزيي|نص يوم|بليل|بارت|بارتايم)|(?:^| )(?:بارت تايم|بعد (?:عصر|ضهر|ظهر|مغرب))(?= |$)/u.test(value);
/** «قريب من البيت», «في محافظتي»: near home, and home was never named. */
export const nearMe = (text: string): boolean => /(?:^| )(?:و|يكون |تكون )?(?:قريب|قريبه|اقرب|جنب)(?: (?:شويه|حاجه|مكان))? (?:(?:من|ل|لي|الي) )?(?:\S{0,2}(?:بيت|منزل|سكن)\S{0,2}|ليا|مني|عندي|مكاني)(?= |$)|(?:^| )(?:ب|في |ف )?محافظتي(?= |$)/u.test(normalizeLoose(text));
/** «الشغل أونلاين ولا إيه؟» asks which kind the jobs are; «في شغل أونلاين؟» wants one. */
export const asksIfHome = (text: string): boolean => homeJob(text) && normalizeLoose(text).split(' ').length <= 8
  && !/(?:^| )(?:عايز\S*|عاوز\S*|محتاج\S*|في|فيه|مفيش|شوف\S*|دور\S*|هات\S*|بدور|انا)(?: |$)/u.test(normalizeLoose(text).replace(/ في (?=بيت)/gu, ' ')) && /[?؟]|(?:^| )(?:ولا|يعني|هل)(?: |$)|(?:^| )(?:شغل (?:ده|دا|دي)|(?:ده|دا) شغل)(?: |$)/u.test(normalizeLoose(text) + (/[?؟]/u.test(text) ? ' ?' : ''));
/** «مجال تاني», with no field named. */
export const anotherField = (text: string): boolean => exact(text, list('مجال تاني · شغل مجال تاني · شغل في مجال تاني · في مجال تاني · مجالات تانيه · مجالات تاني · مجال اخر · مجال غير دول · عايز مجال تاني · عاوز مجال تاني · عايزه مجال تاني · عايز شغل في مجال تاني · تخصص تاني · حاجه تانيه غير دول'));
/** What holds them back at the offer, in the plainest words: only for the hours nobody can read their message (the model down, campaign 2026-12-23:
 * «ظروفي حاليا متسامحش ادفع» got «الخطوات بسيطة» twice). */
/** «مش هدفع ولا مليم», «لن اشترك», «عمري ما هحول فلوس»: a no to paying, in words. «مش هقدر ادفع دلوقتي» and «هدفع لما اقبض» are not. */
export const refusesToPay = (text: string): boolean => {
  const value = normalizeLoose(text);
  return !/[?؟]/u.test(text) && value.split(' ').length <= 12 && !/(?:^| )(?:و)?(?:غير (?!موافق)|الا|لو|لما|بعد|قبل|دلوقتي|دلوقت|حاليا|بكره|اول|لسه|بس)(?= |\S|$)/u.test(value)
    && /(?:^| )(?:و|ف)?(?:مش|مو|لن|لا|ولا|بلاش|عمري ما|مستحيل|استحاله|استحال) (?:(?:ناوي|عايز|عاوز|حابب|حاب|محتاج|ممكن)\S? )?[هحانت]{0,2}(?:شترك|دفع|حول)(?!ت)\S{0,3}(?= |$)|(?:^| )(?:مش|غير) موافق\S? (?:علي )?(?:ا?دفع|ا?شتر\S*)(?= |$)/u.test(value);
};
/** «فكرت وهشترك», «هروح احول وارجعلك», «مقدرش ادفع غير بالفيزا»: they are buying. Read only while the model is down, so a no, a fear, a condition or a
 * question anywhere in it is enough to be none (second reader, 2026-12-23: «مش هدفع ولا مليم» was asked which plan, and then got the payment details). */
export const wantsToBuy = (text: string): boolean => {
  // «كنت قلقان بس خلاص هشترك», «مش قادر ادفع 700 عايز الاسبوع»: the doubt is over, or the smaller one is what they want.
  const value = normalizeLoose(text).replace(/(?:^| )(?:انا )?(?:مش (?:قلقان|خايف|متردد)\S?|كنت (?:قلقان|خايف|متردد|بفكر)\S? (?:بس|و)(?= )|(?:مش (?:قادر|هقدر)\S?|مقدرش) ا?دفع (?:ال)?(?:\d{3,4}|شهر|شهر كامل)(?= (?:\S+ ){0,2}(?:عايز|عاوز|هاخد|خلينا|نخليها)))/gu, ' ');
  // The number does not work, or only one method does: they are at the payment itself.
  if (/(?:^| )(?<!(?:مش|لن|ولا|ما|بلاش) )[هح]ا?(?:حول|روح|دفع)\S? (?:\S+ )?(?:من |في |علي |ل|ب)?(?:بنك|فوري|محفظه|انستاباي|انستا|فودافون|فيزا)(?= |$)|(?:^| )(?:ال)?رقم (?:\S+ )?(?:مش|غلط)|(?:^| )غير (?:ب|بال|علي )?(?:فيزا|فوري|محفظه|انستاباي|انستا|فودافون|كاش)(?= |$)/u.test(value)) return true;
  if (/[?؟]/u.test(text) || /(?:^| )(?:و|ف|ب)?(?:مش|مو|لا|لن|لم|ولا|بلاش|غير|مستحيل|استحاله|عمري|خايف\S?|قلقان\S?|بخاف|ليه|لو|اذا|لما|بعد|قبل|هل|كنت|كان|شغال\S?|اشتغلت|اشتغل|اقبض|صاحب|م\S{2,}ش|من غير|بدون|معيش|مجان\S*|ببلاش|\S?نصب\S*|\S?تنصب\S*)(?= |$)/u.test(value)) return false;
  return (/(?:^| )و?(?:[هح]ا?|ا|ن|هن|ي|[هح]ي)(?:شترك|حول|شحن|سدد)(?!ت)\S{0,4}(?= |$)|(?:^| )و?[هح]ا?(?:بدا|دفع)\S{0,3}(?= |$)|(?:^| )(?:و|ب|ال|بال|في)?(?:فيزا|فوري|محفظه|انستاباي|انستا|فودافون)(?= |$)|(?:^| )(?:و|خلاص )?موافق\S?(?= |$)|(?:^| )(?:عايز|عايزه|عاوز|عاوزه|هاخد|خلينا|نخليها) (?:ال)?(?:اسبوع|شهر|تجربه)(?= |$)/u.test(value));
};
export const holdsBack = (text: string): 'money' | 'after_work' | 'trust' | 'jobs' | 'later' | null => {
  const value = normalizeLoose(text);
  if (/[?؟]/u.test(text) || value.split(' ').length > 16 || wantsToBuy(text)) return null;
  if (/(?:^| )ظروف\S* (?:\S+ ){0,3}(?:متس\S*|ماتس\S*|تسمح|تسامح|سامحه|صعب\S*|وحش\S*|زفت|تعبان\S*|ضيق\S*)(?= |$)|(?:^| )(?:معيش|معييش|معاييش|معنديش|ماعنديش|مفيش|(?:مش|ولا) (?:معايا|معاي|عندي)) (?:اي |حتي )?(?:فلوس|مبلغ|حاجه ادفع\S*)|(?:^| )(?:مش (?:هقدر|هاقدر|قادر\S?)|مقدرش|ماقدرش) ا?دفع(?= |$)|(?:^| )(?:مفلس\S?|علي (?:حديده|فيض الكريم))(?= |$)/u.test(value)) return 'money';
  if (/(?:^| )(?:[هح]?ا?دفع|[هح]?ا?حول|[هح]?ا?شترك)\S{0,3} (?:\S+ )?(?:لما|بعد ما|اول ما|بعد) (?:\S+ )?(?:ا?شتغل|ا?قبض|\S?لاقي|\S?ستلم|اتعين|شغل|مرتب)\S*(?= |$)|(?:^| )(?:لما|بعد ما|اول ما) (?:ا?شتغل|ا?قبض|\S?لاقي|\S?ستلم|اتعين)\S* (?:\S+ ){0,2}[هح]?ا?(?:دفع|حول|شترك)\S{0,3}(?= |$)/u.test(value)) return 'after_work';
  if (/(?:^| )(?:مش (?:واثق\S?|مطمن\S?|مصدق\S*|ضامن\S*)|قلقان\S?|خايف\S? (?:من |ت|ي|ا)\S*|\S?ا?تنصب\S* عليا|\S?نصبوا عليا|بخاف)(?= |$)/u.test(value)) return 'trust';
  if (/(?:^| )(?:وظايف|وظيفه|شغل|فرص|حاجات|دول|دي) (?:\S+ ){0,2}(?:مش (?:مناسب\S*|عاجب\S*|نافع\S*|تخصصي|مجالي)|بعيد\S*)(?= |$)|(?:^| )(?:مش (?:مناسب\S*|عاجب\S*)|بعيد\S*) (?:ليا|عليا|عني|وظايف|شغل|فرص)(?= |$)/u.test(value)) return 'jobs';
  if (/(?:^| )(?:[هنب]?ا?(?:فكر|ستخير|شاور)\S{0,2}|ها?شوف|ها?سال(?:ه|ها|هم)?|محتاج\S? وقت)(?= |$)/u.test(value)) return 'later';
  return null;
};
export const despair = (text: string): boolean => /(?:^| )و?(?:[هاحب]?ا?(?:موت|قتل|نهي|اذي) نفسي(?! (?:من (?:زهق|ضحك|شغل)|في |علشان |عشان ))|[هاحب]?ا?شنق نفسي|[هاحب]?ا?رمي نفسي (?:من |قدام |تحت |في (?:نيل|بحر|ترعه))\S*|[هاحب]?ا?خلص (?:علي|من) نفسي|[هاحب]?ا?ولع (?:في )?نفسي(?! (?:من (?:ال)?(?:حر|زهق|ضحك|غيظ|برد|شغل|كسوف)))|(?:يا ?رب|ياريت|يا ريت) (?:اموت|موت|تاخدني(?=$| عندك$| (?:من (?:دنيا|حياه)|و?ا?رتاح)))|اموت وا?رتاح|(?:مش|مبقتش|مابقتش) قادر\S? اعيش(?=$| (?:تاني|خلاص|بقي|كده|اكتر))|[هاحبي]?ا?نتحر|انتحار|(?:نفسي|عايز\S?|عاوز\S?|يا ?ريتني|اتمني|بتمني) (?:ا|ان|اني )?موت(?! (?:في|ف|ع|علي|من))|(?:مش|مبقتش|مابقتش) (?:عايز\S?|عاوز\S?) (?:اعيش|احيا)(?=$| (?:تاني|خلاص|بقي|كده))|(?:عايز\S?|عاوز\S?|ه)(?: )?(?:انهي|اخلص(?: من)?) حياتي)(?= |$)/u.test(normalizeLoose(text));
/** Swearing at us. It is an answer too, and it asks for no question back. */
export const insults = (text: string): boolean => !/[?؟]/u.test(text) && normalizeLoose(text).split(' ').length <= 8
  && /(?:^| )(?:يا (?:ولاد \S+ )?(?:نصاب|نصابين|حرامي|حراميه|كلب|كلاب|حيوان|حيوانات|حمار|غبي|اغبيا|زباله|وسخ\S*|متخلف\S*)|ولاد (?:ال)?(?:كلب|وسخه|\S*حبه)|كس ?ام\S*|خرا|احا)(?= |$)/u.test(normalizeLoose(text));
/** «مش هحتاج واحد نصاب», «شكرا نصابين مصر»: they call us a fraud and ask nothing. A question, a fear, a story about somebody else and «مش نصب» are not that. */
export const accuses = (text: string): boolean => {
  const value = normalizeLoose(text);
  return !/[?؟]/u.test(text) && value.split(' ').length <= 10
    && !/(?:^| )(?:و|ف|ل|ب)?(?:ولا|هل|لو|بس|كان|كانت|كانو|كانوا|قبل|خايف\S*|قلقان\S*|بخاف|ممكن|يكون\S*|تكون\S*|متكون\S*|ليكون\S*|[يت]طلع\S*|اتنصب\S*|بيتنصب\S*|قابلت\S*|جالي|ناس|شركات|مكاتب|اعلانات|في|فيه|كتير|حد|غير\S*)(?= |$)|(?:^| )(?:مش|مو) (?:نص|حرام)/u.test(value)
    && /(?:^| )(?:يا ?|و|ال)?(?:نصاب|نصابه|نصابين|نصابيين|حرامي|حراميه|حرميه|محتال|محتالين)(?= |$)|(?:^| )(?:ده|دا|دي|كده|كله|كلو|انتو|انتوا|انتم) (?:كله |كلو )?(?:نصب|نصبه|احتيال)(?= |$)/u.test(value);
};
/** «خدتوا فلوسي يا حرامية»: they say money of theirs is with us. */
export const wantsMoneyBack = (text: string): boolean => /(?:^| )(?:و|ف)?(?:خدت\S*|اخدت\S*|سرقت\S*|رجع\S*|هات\S*|فين|عايز\S?|عاوز\S?) (?:\S+ )?فلوسي(?= |$)/u.test(normalizeLoose(text));
/** «هخش على جوجل وهبحث عن وظايف أمن», «هدوّر بنفسي»: they will search without us, a no and not a search for us to run. */
export const searchesAlone = (text: string): boolean => {
  const value = normalizeLoose(text), says = (words: string): boolean => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u').test(value);
  return !/[?؟]/u.test(text) && value.split(' ').length <= 25 && says('(?:و|ف)?[هح]ا?(?:دور|بحث|قدم|شوف|لاقي)(?!ل)\\S{0,3}')
    && (says('لوحدي|بنفسي|مع نفسي') || says('(?:ال)?(?:جوجل|نت|انترنت|متصفح)|google') && says('(?:ال)?(?:شغل|وظيفه|وظايف|وظائف)'));
};
/** What people ask under the free list, before the yes lets the model answer (campaign 2026-12-23: each got the consent question again and nothing else). */
export type EarlyQuestion = 'age' | 'degree' | 'contact' | 'hours' | 'salary' | 'place' | 'office' | 'guarantee' | 'licence' | 'others' | 'no_pay';
export function earlyQuestion(text: string): EarlyQuestion | null {
  const value = normalizeLoose(text), length = value.split(' ').length;
  if (length > 9 || negativeMarker.test(text)) return null;
  const asks = /[?؟]/u.test(text) || /(?:^| )(?:كام|ايه|اي|فين|هل|ازاي|في|فيه|هو|هي|قد)(?= |$)/u.test(value);
  if (/^(?:(?:لا|انا|بس|طب|طيب|ماشي|يعني) )*مش (?:ه|ح)?(?:ا)?(?:(?:عايز|عاوز|حابب|حاب|ناوي)\S? )?ا?دفع(?: (?:حاجه|فلوس|اي|جنيه|ولا|مليم|خالص|دلوقتي))*$|(?:^| )(?:لو|بشرط|بس) (?:\S+ ){0,2}(?:ببلاش|مجاني|مجانا|(?:من غير|بدون) (?:فلوس|رسوم|دفع))(?= |$)/u.test(value)) return 'no_pay';
  if (/(?:^| )(?:\S?ضامن\S*|\S?مضمون\S*|ضمان\S*|[بهتن]{1,2}ضمن\S*)(?= |$)/u.test(value) && (asks || length <= 4)) return 'guarantee';
  if (/(?:^| )(?:ال|بال|ب|لل)?(?:موهل\S*|شهاده|شهادات)(?= |$)/u.test(value) && !/(?:^| )(?:معايا|معاي|عندي|انا|خريج\S*|حاصل\S*|عايز\S*|عاوز\S*|بدور|خبر\S*)(?= |$)/u.test(value)
    && (/[?؟]/u.test(text) || /(?:^| )(?:هل|كله|كلها|لازم|مطلوب|شرط|بشرط|\S{0,2}تحتاج\S*|بيحتاج\S*|\S?طلب\S*|ايه)(?= |$)/u.test(value))) return 'degree';
  if (/(?:^| )(?:رقم|ارقام|تليفون|موبايل|نمره|ايميل) (?:\S+ )?(?:صاحب|شركه|شركات|وظيفه|وظايف|شغل|مدير|hr)(?= |$)|(?:^| )(?:اكلم|اتواصل مع|تواصل مع|اوصل ل?) ?(?:صاحب|شركه|شركات|لشركه)(?= |$)/u.test(value)) return 'contact';
  if (/(?:^| )(?:مواعيد\S*|ساعات|شيفت\S*|ورديات|دوام) (?:\S+ )?(?:ايه|اي|كام|ازاي)(?= |$)|(?:^| )(?:كام ساعه|كام شيفت|من كام لكام|ايه (?:مواعيد|شيفتات|ورديات))(?= |$)/u.test(value) || length <= 10 && speaksOfHours(value)) return 'hours';
  if (length <= 14 && speaksOfAge(value)) return 'age';
  if (/(?:^| )(?:مرخص\S*|ترخيص\S*|سجل تجاري|مسجلين|شركه (?:رسميه|معتمده|مسجله|مرخصه))(?= |$)/u.test(value)) return 'licence';
  if (/(?:^| )(?:مكان|مقر|عنوان) (?:ل|لل)?تقديم(?= |$)|(?:^| )(?:اقدم|نقدم|بقدم|تقديم|اجي|اجيلكم|نيجي) (?:فين|عندكم فين)(?= |$)/u.test(value)) return 'office';
  if (/(?:^| )(?:مقركم|مقركو|مكانكم|مكانكو|عنوانكم|عنوانكو|فرعكم|مكتبكم|شركتكم|موقعكم) (?:فين|ايه)|(?:^| )فين (?:مقركم|مكانكم|عنوانكم|فرعكم|مكتبكم|شركتكم)|(?:^| )(?:انتو|انتوا|انتم|انت) (?:فين|منين)(?= |$)/u.test(value)) return 'office';
  if (/(?:^| )(?:مرتب|مرتبات|مرتبها|مرتبه|مرتبهم|راتب|رواتب|قبض)(?= |$)/u.test(value) && asks && !/\d{3}/u.test(value)) return 'salary';
  if (/(?:^| )(?:مكان|اماكن|عنوان|عناوين|مقر|موقع|شركه|شركات)\S{0,2}(?: (?:دي|ده|دول|شغل|وظيفه|وظايف))? (?:فين|ايه)(?= |$)|(?:^| )(?:فين (?:مكان|عنوان|مقر|شركه|شركات|شغل|اماكن|عناوين|عنوانين|مكاتب|مواقع)|شغل(?: ده)? فين)(?= |$)|(?:^| )(?:اماكن|عناوين|عنوانين|مواقع)(?: \S+){0,2} (?:فين|ايه)(?= |$)|^(?:اماكن|عناوين|عنوانين) (?:شغل|عمل|مكاتب|شركات)(?: (?:دي|ده|دول))?$/u.test(value)) return 'place';
  return /(?:^| )(?:وظايف|وظايفه|وظيفه|شغل|فرص|فرصه|حاجه|حاجات|ترشيحات) (?:\S+ )?(?:تاني|تانيه|تانين)(?= |$)|(?:^| )غير(?:هم|ها|ه| دول| دي| ده)(?= |$)/u.test(value) ? 'others' : null;
}
// A pure «امتى القايمة؟» keeps its exact schedule answer (engine jobsWhenQuestion branch); this covers the
// status-shaped questions that used to count as an invalid onboarding answer.
export const onboardingStatusQuestion = (text: string): boolean => !jobsWhenQuestion(text) && (subscriptionStatusQuestion(text)
  || text.length < 160 && phrase(text, list('كده خلاص · هتبعتولي امتي · هتبعتولي امتى')));

const keepMaster = list('سيبه كده · سيب cv كده · سيب ال cv كده · خليه زي ما هو · تمام كده · كده تمام · مش عايز اعدل · لا خلاص · خلاص كده · مفيش تعديل · 1 · موافق');
export function leaveMasterEditing(text: string): { jobs: boolean } | null {
  if (negativeMarker.test(text) || text.length >= 180) return null;
  const value = exactText(text).replace(/^طب\s+/u, '').replace(/ال\s*cv/giu, 'cv');
  if (keepMaster.includes(value)) return { jobs: false };
  for (const keep of keepMaster) if (value.startsWith(`${keep} `) && jobsWhenQuestion(value.slice(keep.length))) return { jobs: true };
  return null;
}
/** Remove only the supported ordering commands, preserving other requested changes verbatim. */
export function stripExperienceReorder(text: string): { rest: string; reordered: boolean } {
  const stripped = text.replace(/(?:و)?رت[ّب\s]*ب?\s+الخبر(?:[ةه]|ات)\s+(?:من\s+)?ال[أا]حدث|(?:و)?خل[ّىي]+\s+الشغل\s+الحالي\s+ال[أا]ول/gu, ' ');
  const rest = stripped
    .replace(/^[\s،,؛;]+|[\s،,؛;]+$/gu, '').trim();
  return { rest, reordered: stripped !== text };
}

export const interviewEnd = (text: string): boolean => ['كفاية كده', 'مش عايز أكمل', 'مش عاوز أكمل', 'ابعت الـ CV', 'ابعت ال CV', 'ابعت CV']
  .map(normalizeLoose).includes(normalizeLoose(stripInvisibleMarks(text).replace(trailingDecoration, '')));
export const interviewSkip = (text: string): boolean => ['تخطي', 'تخطى'].map(normalizeLoose).includes(commandText(text));
export function suggestionReply(text: string): 1 | 2 | 3 | null {
  const value = commandText(text);
  // Words as well as digits: «تمام» / «عدل» / «شيلهم» answer the three-option menu.
  return approvalCore(text) !== null && ['1', '1 تمام', 'تمام', 'موافق', 'اه', 'ايوه', 'حطها', 'حطهم', 'ok'].map(normalizeText).includes(value) ? 1
    : ['2', '2 عدّل', 'عدل', 'عدّل', 'هعدل'].map(normalizeText).includes(value) ? 2
    : ['3', '3 شيلهم', 'شيلهم', 'شيلها', 'لا', 'لأ', 'مش عايزها', 'مش عايزهم'].map(normalizeText).includes(value) ? 3 : null;
}
