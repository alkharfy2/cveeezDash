/** What a customer's short answer means, read by rules: nothing of it goes to a model before they agree. */
import { normalizeDigits, normalizeLoose } from '../../funnel/arabic';
import type { MilitaryStatus } from '../match/types';
import type { Degree, Licence } from './ad-details';
import type { AdQuestion, Asked } from './guided-copy';
import type { GuidedJob } from './guided-state';
import { outsideCurrentFields, searchChoices, yearsOfWork } from './job-search';
import { phraseMatcher } from '../jobs/roles';
import { menuChoice } from './grammar';
import { customerPlace } from './customer-place';

const loose = (text: string): string => normalizeDigits(normalizeLoose(text)).trim();
const has = (value: string, words: string): boolean => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u').test(value);
export const isQuestion = (text: string): boolean => /[?؟]/u.test(text)
  || has(loose(text).split(' ').slice(0, 2).join(' '), 'هو|هي|هل|ايه|كام|بكام|ليه|ازاي|امتي|فين|مين|يعني ايه|انتو|انتم')
  || /(?:^| )(?:ايه|كام|بكام|ليه|ازاي|امتي)$/u.test(loose(text));

/** Wider than a question: whoever may be asking something is never left without a reply. */
export const asksSomething = (text: string): boolean => /[\p{L}\p{N}]/u.test(text) && (isQuestion(text) || /^(?:(?:و|طب|طيب|هو|هي|بس) )*(?:في|فيه|فيها|عندك\S*|معاك\S*|لسه|بتوفر\S*|بتدو\S*|بتاخدو\S*) \S/u.test(loose(text)) || has(loose(text), '[وف]?(?:هو|هي|هل|ايه|اي|ليه|ازاي|فين|منين|امتي|كام|بكام|مين|ينفع|ممكن|يعني|متاح|المتاح|عايز اعرف|عاوز اعرف|عايزه اعرف|عاوزه اعرف|مش فاهم\\S*)'));
/** «ينفع ابعت فويس», «ممكن أتكلم صوت»: they ask to speak instead of writing. */
export const asksToSpeak = (text: string): boolean => { const value = loose(text); return value.split(' ').length <= 9 && has(value, '(?:هو )?(?:ينفع|هينفع|ممكن|اقدر|هل|عايز\\S?|عاوز\\S?)(?: \\S+){0,3} \\S{0,3}(?:فويس\\S*|فويز\\S*|ريكورد\\S*|تسجيل|تسجيلات|صوت|صوتي|صوتيه|voice)'); };

const COUNT: Record<string, number> = { 'سنتين': 2, 'تلات': 3, 'تلاته': 3, 'ثلاث': 3, 'اربع': 4, 'اربعه': 4, 'خمس': 5, 'خمسه': 5, 'ست': 6, 'سته': 6, 'سبع': 7, 'سبعه': 7, 'تمان': 8, 'تمن': 8, 'تسع': 9, 'تسعه': 9, 'عشر': 10, 'عشره': 10 };
/** `asked`: the message answers «خبرتك كام سنة؟», so a bare number is the answer. «3 سنين» in the list of three things is one too; «25 سنة» is an age. */
export function saidYears(text: string, asked = false): number | null {
  // «انا عمري 15 سنه» was read as fifteen years of work, and a child got the price (Dec 26).
  const said = loose(text), own = withoutAge(said).replace(asked ? /$^/u : YOUNG, ' ');
  if (own !== said) return own.trim() ? saidYears(own.replace(/\s+/gu, ' ').trim(), asked) : null;
  // «عندي 25 سنة وخبرة سنتين»: with their age taken out, what is left says the years of work.
  const whole = loose(text), rest = whole.replace(/(^| )(?:1[89]|[2-6]\d) ?سنه(?= \S)/u, '$1');
  return (rest === whole ? null : yearsIn(rest, false)) ?? yearsIn(text, asked);
}
const AGE_SAID = /(?:^| )(?:سني|عمري|السن|سن|العمر|عمر)(?: هو)? ?(\d{2}) ?(?:سنه|عام)?(?= |$)(?! (?:(?:ل|الي|لحد|لغايه|حتي) ?)?\d{2}(?= |$))/gu;
const withoutAge = (value: string): string => value.replace(AGE_SAID, ' ');
/** After a number of years: these are years of work. «عندي 17 سنة في تانية ثانوي» is an age. */
const OF_WORK = '(?! (?:(?:ال)?خبر\\S*|شغل|بشتغل|شغال\\S?|من (?:ال)?(?:خبر|شغل|عمل)\\S*|(?:في|ف)(?! (?:ال)?(?:اولي|تانيه|ثانيه|تالته|ثالثه|صف|مدرسه|ثانوي\\S*|اعدادي\\S*|كليه|جامعه|معهد|شغل (?:ليا|لي|ليه|ولا|عندكم|عندك|متاح|متوفر|مناسب|ينفع|ينفعني|يناسبني))(?= |$)))(?= |$))';
/** «عندي 16 سنة» with nothing about work after it. */
const YOUNG = new RegExp(`(?:^| )(?:انا عندي 1[1-7]|عندي 1[4-7]) ?(?:سنه|عام)(?= |$)${OF_WORK}`, 'u');
const MORE_THAN = /(?:^| )(?:اكتر|اكثر|ازيد) من ?(\d{1,2}) ?(?:سنه|سنين|سنوات|عام)(?= |$)/u;
function yearsIn(text: string, asked: boolean): number | null {
  const value = loose(text);
  if (has(value, '(?:من غير|بدون|بلا|مفيش|معنديش|ماعنديش|مليش|ماليش|لا يوجد|عديم) (?:اي )?(?:خبره|خبرات)|(?:اول|لاول) مره|اول شغل|مشتغلتش|ماشتغلتش|(?:لسه )?(?:متخرج|خريج|خريجه) (?:جديد|جديده|حديث|حديثه)|حديث(?:ه)? (?:ال)?تخرج')) return 0;
  if (asked && /^(?:لا|لسه|لا لسه|صفر|0|مفيش|مفيش لسه|معنديش|ماعنديش|مبتدي|مبتديه|ولا سنه|لا يوجد|مليش|ماليش)$/u.test(value)) return 0;
  const known = yearsOfWork(text);
  if (known !== null) return known;
  // «اكتر من 20 سنة» is how long they worked; an age is one number.
  const over = MORE_THAN.exec(value);
  if (over && +over[1] <= 45) return +over[1];
  const n = /(?:^| )(\d{1,2}) ?(?:سنه|سنين|سنوات|عام|اعوام)(?= |$)/u.exec(value);
  if (n) return +n[1] < 18 || asked && +n[1] <= 45 ? +n[1] : null;
  const word = new RegExp(`(?:^| )(${Object.keys(COUNT).filter(key => key !== 'سنتين').join('|')}) (?:سنين|سنوات|سنه)(?= |$)`, 'u').exec(value);
  if (word) return COUNT[word[1]];
  if (has(value, 'سنتين')) return 2;
  if (has(value, 'سنه ونص|سنه ونصف|سنه و نص')) return 1.5;
  // «سنة خبرة», the way most people write it.
  if (has(value, 'سنه (?:واحده )?(?:خبره|خبرات)|و?(?:خبره|خبرتي) (?:حوالي )?سنه(?: واحده)?')) return 1;
  if (has(value, '(?:\\d{1,2} )?(?:شهور|شهر|شهرين|اشهر)') && (asked || has(value, '(?:\\d{1,2} (?:شهور|شهر|اشهر)|شهرين)'))) return 0;
  if (!asked) return null;
  if (has(value, 'سنه')) return 1;
  const alone = /^(?:حوالي |تقريبا )?(\d{1,2})$/u.exec(value);
  return alone && +alone[1] <= 45 ? +alone[1] : COUNT[value] ?? null;
}

/** The years as one item of the list they were asked for: «كاشير، سنة، القاهرة», or «سنة» alone. */
export function listedYears(text: string): number | null {
  for (const part of text.split(/[،,\n]+/u).map(loose)) {
    if (/^(?:سنه|سنه واحده|مفيش|من غير|بدون|معنديش|ماعنديش|ما عنديش|لا يوجد|صفر)$/u.test(part)) return part.startsWith('سنه') ? 1 : 0;
    const n = /^\d{1,2}$/u.test(part) ? +part : COUNT[part] ?? null;
    if (n !== null && n < 18) return n;
  }
  return null;
}

/** «عندي 17 سنة في القاهرة»: where they live, not where they worked. */
const whereNotWork = (value: string): string => value.replace(/ (سنه|عام) (?:في|ف) (\S+(?: \S+)?)/gu, (all, unit: string, after: string) => saidPlace(after).place && !searchChoices(after).field ? ` ${unit} من ${after}` : all);
/** «18 إلا شهرين», «هكمل 18 الشهر الجاي»: seventeen. */
const SOON = /(?:^| )(?:الا|(?:ال)?جاي|(?:ال)?جايه|هكمل|هتم|هبقي|اكمل|اتم|قربت|داخل|داخله|كمان|باقي|فاضل|م?ا? ?(?:كملتش|تميتش))(?= |$)/u;
const nearly = (value: string, age: number): number => age === 18 && SOON.test(value) ? 17 : age;
const ME = new RegExp(`(?:^| )[وف]?(?:انا (?:(?:بنت|ولد|شاب|شابه|طالب|طالبه) )?(?:عندي )?|عندي )(\\d{2}) ?(?:سنه|عام)(?= |$)${OF_WORK}`, 'gu');
const WORK = 'خبره|خبرتي|بشتغل|شغال|شغاله|بقالي|اشتغلت|قعدت';
/** «بدأت شغل وأنا 16 سنة»: how old they were then. */
const STARTED = /(?:^| )و?(?:بدات|ابتديت|بديت|اشتغلت|نزلت|اتعلمت|سافرت|اتجوزت|كنت (?:شغال\S?|بشتغل))(?= |$)/u;
/** «ومعنديش خبرة» says nothing about what the number beside it is. */
const withoutNoWork = (value: string): string => value.replace(/(?:^| )و?(?:معنديش|ماعنديش|ما عنديش|مفيش|من غير|بدون|بلا|مليش|ماليش) (?:اي )?(?:خبره|خبرات|شغل)(?= |$)/gu, ' ').replace(/ +/gu, ' ');
/** «انا عندي 17 سنة», «وانا 35»: in the first person, and now. «بدأت شغل وأنا 16 سنة ودلوقتي عندي 30 سنة» is thirty. */
export function myAge(text: string): number | null {
  const value = whereNotWork(loose(text));
  for (const m of value.matchAll(ME)) {
    const n = +m[1], before = value.slice(0, m.index), explicit = /انا/u.test(m[0]);
    if (n < (explicit ? 11 : 14) || n > 75 || /(?:^| )(?:من|ساعه|وقت|لما|كنت|خبره|خبرتي|بقالي)$/u.test(before)) continue;
    if (/^ ?و/u.test(m[0]) && STARTED.test(before)) continue;
    if (!explicit && has(withoutNoWork(value), WORK)) continue;
    return nearly(value, n);
  }
  // «انا 35», «أنا عندي ١٧، أدفع إزاي؟»: no «سنة», and nothing counted after it.
  const last = /(?:^| )و?انا (?:(?:بنت|ولد|شاب|شابه|طالب|طالبه) )?(?:عندي )?([1-7]\d)(?:$|(?= (?:و(?!خبر)\S+|عايز\S?|عاوز\S?|محتاج\S?|نفسي|ينفع|ممكن|هل|لو|بس|لسه|طالب\S?|ادفع|اشترك|اقدر|من (?!(?:ال)?(?:خبر|شغل|عمل))\S+)(?= |$)))/u.exec(value);
  return last && +last[1] >= 14 && +last[1] <= 75 ? nearly(value, +last[1]) : null;
}
/** «عندي 25 سنة», «سني 40», «27 سنة»; `asked`: «27» or the year of birth. */
export function saidAge(text: string, asked = false, nowMs = 0): number | null {
  const value = loose(text), fits = (n: number): number | null => n >= 14 && n <= 75 ? n : null;
  // «الإعلان لحد 30 سنة وأنا 35»: theirs, not the ad's.
  const mine = labelledAge(text) ?? myAge(text);
  if (mine !== null) return mine;
  const told = withoutNoWork(value), bare = has(told, `${WORK}|مطلوب|يشترط|بيشترط|${RULE}|(?:من|طول) \\d{1,2} ?(?:سنه|عام)`) || MORE_THAN.test(value) ? null
    : /(?:^| )(?<!(?:^| )(?:لحد|لغايه|حتي|الي|لي|ل|من|فوق|تحت) )(1[89]|[2-6]\d) ?(?:سنه|عام)(?= |$)/u.exec(value);
  // «والدي عنده 45 سنة», «20 سنة ابني» are no age of theirs; «35 سنة وعندي بنت» is.
  if (bare) return !FOR_THEM.test(value) && (OTHERS.test(value.slice(0, bare.index + 1)) || OTHERS.test(value.slice(bare.index + bare[0].length).split(' ').slice(0, 2).join(' ').replace(/^ و.*$/u, ''))) ? null : fits(nearly(value, +bare[1]));
  if (!asked) return null;
  const born = /(?<!\d)(19[4-9]\d|20[01]\d)(?!\d)/u.exec(value);
  if (born) return fits(new Date(nowMs).getUTCFullYear() - +born[1]);
  // «المرتب 16 الف», «16 شارع النصر», «ابني 16 سنة» are no age of theirs, and a wrong one under 18 takes every job away.
  const alone = /^(?:(?:انا|عندي|حوالي|تقريبا) )*(\d{2})(?: ?(?:سنه|عام))?(?: (?:تقريبا|بالظبط|تمام))?$/u.exec(value) ?? /(?<!\d)(1[89]|[2-7]\d)(?! ?(?:\d|الف|الاف|جنيه|ساعه|ساعات|يوم|شارع))/u.exec(value);
  return alone ? fits(+alone[1]) : null;
}
/** «هو لازم 18 سنة؟»: the rule of the subscription or of an ad, no age of theirs. */
const RULE = 'لازم|شرط|الشرط|بشرط|الاشتراك|اشتراك|للاشتراك|اقل|ليه';
/** The age they are known by from here on. Told they are too young for us, «هو لازم 18 سنة؟» makes nobody eighteen: only their own age in their own words does. */
export function ageNow(text: string, was: number | null | undefined): number | null {
  const age = saidAge(text);
  if ((was ?? 18) >= 18 || age !== null && age < 18) return age;
  const value = loose(text), own = /(?:^| )و?(?:سني|عمري)(?= )/u.test(value) ? labelledAge(text) : myAge(text);
  if (own !== null || isQuestion(text) || has(value, RULE) || SOON.test(value)) return own;
  const alone = new RegExp(`^(?:(?:لا|لاء|قصدي|اقصد|دلوقتي|معلش|غلط|اسف|اسفه|بس|عفوا|سوري|انا|عندي|سن|السن|العمر) )*(\\d{2})(?: ?(?:سنه|عام)(?= |$)${OF_WORK})?(?= |$)(?! (?:سنه|عام))`, 'u').exec(value);
  return alone && +alone[1] >= 18 && +alone[1] <= 75 && !/^ ?(?:الف|الاف|جنيه|ساعه|ساعات|يوم|شارع|\d)/u.test(value.slice(alone[0].length)) ? +alone[1] : null;
}
/** «والدي عنده 45 سنة», «عندي بنت في سن 17»: somebody else's age. «انا بنت عندي 17 سنة» is her own. */
const OTHERS = /(?:^| )(?:[ولب]|ول)?(?:ابني|بنتي|ولدي|اولادي|عيالي|اخويا|اخوي|اختي|والدي|والدتي|ابويا|بابا|ماما|امي|جوزي|زوجي|مراتي|زوجتي|عمي|عمتي|خالتي|حفيدي|قريبي|قريبتي|صاحبي|صاحبتي|صديقي|صديقتي|عنده|عندها|عندهم|عندي (?:بنت|ولد|ابن|طفل|طفله|اخ|اخت|اولاد|عيال))(?= |$)/u;
/** «عايز شغل لابني 24 سنة»: the job is for them, and so is the age. */
const FOR_THEM = /(?:^| )(?:ال)?(?:شغل|شغلانه|وظيفه|عمل|فرصه)(?: \S+){0,3} ل(?:ابني|بنتي|اخويا|اخوي|اختي|جوزي|زوجي|مراتي|زوجتي)(?= |$)/u;
/** «17 وعايز ادفع ازاي», when their age is the question. */
export function youngFirst(text: string): number | null {
  const n = new RegExp(`^(?:(?:انا|عندي) )*(1[0-7])(?! ?(?:\\d|الف|الاف|جنيه|ساعه|ساعات|يوم|شارع))(?: ?(?:سنه|عام)(?= |$)${OF_WORK})?(?= |$)(?! (?:سنه|عام))`, 'u').exec(loose(text));
  return n ? +n[1] : null;
}
/** «دي خبرة مش سني», «خبرة 16 سنة» after «عندي 16 سنة»: what was taken for their age was years of work. «17 سنة» said again is their age. */
export const wasYears = (text: string, age: number): boolean => saidAge(text) === null && /(?:^| )(?:ال)?خبر/u.test(withoutNoWork(loose(text)))
  && (new RegExp(`(?:^| )(?:ال)?(?:خبره|خبرتي) (?:\\S+ )?${age}(?= |$)|(?:^| )${age} ?(?:سنه|سنين|عام) (?:ال)?خبر`, 'u').test(loose(text)) || has(loose(text), '(?:دي|دول|ده|قصدي|اقصد) (?:سنين |سنوات |سنه )?(?:ال)?(?:خبره|خبرتي)'));
/** «سني 40», «عمري 15 سنة», «السن 42»: named as an age, and not the ad's («السن 20-30», «مطلوب … السن 25»). */
export function labelledAge(text: string): number | null {
  // «بشتغل من وعمري 16 سنة» is when they started.
  const value = loose(text), own = [...value.matchAll(/(?:^| )و?(?:سني|عمري|ابلغ من (?:ال)?عمر)(?: هو)? ?(\d{1,2})(?= |$)(?! (?:(?:ل|الي|لحد|لغايه|حتي) ?)?\d{2}(?= |$))/gu)]
    .find(one => { const before = value.slice(0, one.index); return !/(?:^| )(?:من|لما|ساعه|وقت)$/u.test(before) && !(+one[1] < 18 && /^ ?و/u.test(one[0]) && /(?:^| )و?(?:بدات|ابتديت|بديت|نزلت)(?= |$)/u.test(before)); });
  // «اشتغلت من سن 16 وعمري 32»: the one that says «my age». A child of ten is a child of ten.
  if (own) return +own[1] >= 6 && +own[1] <= 75 ? nearly(value, +own[1]) : null;
  const found = [...value.matchAll(AGE_SAID)].find(one => !/(?:^| )(?:من|قبل|بعد|تحت|فوق)$/u.test(value.slice(0, one.index)));
  if (found && !/(?:سني|عمري)/u.test(found[0]) && OTHERS.test(value)) return null;
  if (!found || !/(?:سني|عمري)/u.test(found[0]) && has(value, 'مطلوب|يشترط|بيشترط|شرط|مكتوب|(?:ال)?اعلان')) return null;
  return +found[1] >= 14 && +found[1] <= 75 ? nearly(value, +found[1]) : null;
}

/** «2. 23», «2. مواليد 2001» or «23» on a line of its own, in the answer to the list of questions. */
export function listedAge(line: string, nowMs: number): number | null {
  const second = /^\s*2\s*[.)\-–_:]\s*(\D.*|\d{2}(?!\d).*|(?:19|20)\d\d\s*)$/u.exec(normalizeDigits(line))?.[1] ?? line;
  return second !== line || /مواليد/u.test(line) || /^\s*[\d٠-٩]{2}\s*(?:سن[ةه]|عام)?\s*$/u.test(line) ? saidAge(second, true, nowMs) : null;
}

export function saidLicence(text: string, asked = false): Licence | null {
  // «دي مهنية، أنا معايا رخصة خاصة»: theirs, not the ad's.
  const all = loose(text), value = /(?:^| )(?:معايا|معايه|معاي|معيا|معيه|معي|عندي) ((?:\S+ )?\S{0,2}رخص.*)$/u.exec(all)?.[1] ?? all;
  if (!asked && !has(value, '\\S{0,2}(?:رخصه|رخصتي|رخصه)')) return null;
  if (has(value, '(?:درجه )?(?:اولي|اول|1)')) return 'first';
  if (has(value, '(?:درجه )?(?:تانيه|ثانيه|تاني|2)')) return 'second';
  if (has(value, '(?:درجه )?(?:تالته|ثالثه|تالت|3)|مهنيه|مهني')) return 'third';
  return has(value, 'خاصه|خاص|ملاكي|عاديه') ? 'private' : null;
}

const STUDIED: readonly (readonly [Degree, string])[] = [
  [4, 'بكالوريوس|بكالريوس|بكالوريس|ليسانس|لسانس|ماجستير|(?:موهل|تعليم|معهد) عالي|(?:موهل|تعليم|شهاده) جامعي\\S?|(?:خريج\\S{0,2}|متخرج\\S{0,2})(?: من)? (?:ال)?(?:كليه|جامعه)'],
  [3, '(?:ال)?فوق (?:ال)?متوسط\\S?|معهد (?:فني|سنتين)'], [2, '(?:ال)?دبلوم|(?:ال)?ثانويه?|(?:ال)?صنايع|(?:موهل|تعليم|شهاده) متوسط\\S?'], [1, '(?:ال)?(?:اعداديه?|ابتداييه?|ابتدائيه?)']];
/** «معايا دبلوم وعايز شغل من غير مؤهل»: what they hold, up to the next thing they say. */
const OWN_STUDY = /(?<!(?:مش|ما|ولا) )(?:(?<= )|^)و?(?:معايا|معاي|معايه|معيا|معي|معى|حاصل\S?|موهلي|شهادتي|خريج\S{0,2}|متخرج\S{0,2}) (.+?)(?= (?:مش|ولا|بس|لكن|ينفع|تنفع|لازم|مطلوب|و?عا[يو]ز\S?|و?محتاج\S?|و?بدور|والوظيفه|والاعلان)(?: |$)|$)/u;
/** What they studied, only when it is sure: «تجارة» alone may be a diploma or a university, and a student has neither yet. `asked`: the answer to «مؤهلك إيه؟». */
export function saidDegree(text: string, asked = false): Degree | null {
  const all = loose(text), own = OWN_STUDY.exec(all)?.[1], held = own ? STUDIED.find(([, words]) => has(own, words))?.[0] : undefined;
  // «معايا دبلوم مش بكالوريوس», «من غير مؤهل عالي»: the one after the no is not theirs.
  const value = all.replace(/(?:^| )(?:مش|ولا|من غير|بدون|معنديش|ماعنديش|معييش|معيش|مفيش) (?:\S+ )?(?:(?:موهل|تعليم|شهاده) (?:عالي|جامعي)\S?|(?:ال)?(?:بكالوريوس|بكالريوس|بكالوريس|ليسانس|لسانس|ماجستير|دبلوم|ثانويه?))(?= |$)/gu, ' ').trim();
  if (has(value, 'طالب\\S?|لسه (?:\\S+ )?(?:بدرس|ادرس|في)|بدرس|دراسات عليا|دبلومه|دبلوم (?:عالي|تربوي|مهني)|(?:ال)?(?:اولي|اول|تانيه|تاني|ثانيه|تالته|تالت|ثالثه|سنه) (?:ال)?ثانوي')) return null;
  if (!asked) {
    // What an ad asks for, or what they teach.
    if (has(value, 'مطلوب|لازم|يشترط|بيشترط|شرط|مدرس\\S?|معلم\\S?|تدريس|حضانه')) return null;
    if (isQuestion(text) && !has(value, 'معايا|معاي|معيا|عندي|انا|خريج\\S{0,2}|متخرج\\S{0,2}|حاصل\\S?|موهلي')) return null;
  }
  if (held !== undefined) return held;
  if (has(value, '(?:مش (?:محتاج\\S? |معايا |عندي )?|من غير |بدون |معنديش |ماعنديش |معييش |معيش |معاييش |مفيش )(?:اي )?(?:موهل|موهلات|شهاده|شهادات)(?! (?:خبر\\S*|تقدير|صحيه|ميلاد|كورس\\S*|في|علي))|مش متعلم\\S?|محو (?:ال)?اميه')) return 0;
  return STUDIED.find(([, words]) => has(value, words))?.[0] ?? null;
}

const PAY_WORDS: Record<string, number> = { 'اتناشر': 12, 'خمستاشر': 15, 'خمسه عشر': 15, 'عشرين': 20 };
/** «عايز 6000», «مش أقل من 7000», «8 آلاف». */
export function saidSalary(text: string, asked = false): number | null {
  const value = loose(text.replace(/(\d)[,٬،](?=\d{3})/gu, '$1'));
  if (!asked && !has(value, 'مرتب|راتب|مرتبه|بمرتب|براتب')) return null;
  const full = /(?<!\d)(\d{4,5})(?!\d)/u.exec(value), thousands = /(?<!\d)(\d{1,2}) ?(?:الاف|الف|تلاف)(?= |$)/u.exec(value);
  // Asked «يبدأ من كام؟»: «10» and «من عشرة» are thousands.
  const few = !asked || full || thousands ? null : /(?<!\d)(\d{1,2})(?!\d| ?(?:سنه|سنين|سنوات|اولاد|عيال|شهور|شهر|ساعه|ساعات|ايام|يوم))/u.exec(value)?.[1] ?? value.split(' ').map(word => PAY_WORDS[word] ?? COUNT[word]).find(Boolean);
  const n = full ? +full[1] : thousands ? +thousands[1] * 1000 : few && +few >= 3 ? +few * 1000 : null;
  return n !== null && n >= 2000 && n <= 90_000 ? n : null;
}

const CANNOT = /(?:^| )(?:ما ?ينفع\S*|مينفع\S*|مش (?:ه)?(?:ينفع\S*|قدر|اقدر))(?: (?:اروح|انزل|اسافر|اشتغل))?(?: (?:في|ف|ل))? (\S+)( \S+)?/gu;
/** The place in their words, and whether they turned another one down. «أنا من الغربية ما ينفعش القاهرة» is in الغربية; «كنت شغال في الشيخ زايد، من الدقهلية» lives in الدقهلية. */
export function saidPlace(text: string): { place: ReturnType<typeof customerPlace>['place']; refused: boolean } {
  const value = loose(text.replace(/[.،,؛\n]+/gu, ' ')).replace(/\s+/gu, ' ');
  const lives = value.replace(/(?:^| )(?:كنت|اشتغلت)(?: \S+){1,9}?(?= (?:و)?(?:انا )?(?:من|ساكن|ساكنه|مقيم|مقيمه|عايش|عايشه) )/u, ' ');
  const now = lives !== value && customerPlace(lives).place?.governorate ? lives : value;
  const at = (name: string): boolean => !!customerPlace(name).place;
  // One word («القاهرة») or two («كفر الشيخ»).
  const kept = now.replace(CANNOT, (all, one: string, more = '') => at(one) ? ` ${more}` : at(one + more) ? ' ' : all)
    .replace(/(\S+ )?(\S+) (?:بعيد|بعيده)(?= |$)/gu, (all, before = '', one: string) => at(one) ? before : at(before + one) ? ' ' : all);
  return { place: customerPlace(kept).place, refused: kept !== now };
}

/** Common jobs with no field here. Read only where the job itself was asked for: «بنك» or «جيم» elsewhere is about something else. */
export const closedJob = phraseMatcher(['سمكري', 'سمكرة', 'دوكو', 'عفشجي', 'كاوتش', 'غسيل عربيات', 'غسيل سيارات', 'مغسلة', 'محار', 'عامل بناء', 'مقاولات', 'مصاعد', 'فكهاني', 'خضري',
  'مرشد سياحي', 'طيران', 'مضيف', 'مضيفة', 'جنايني', 'رص بضاعة', 'مرتب بضاعة', 'ميرشندايزر', 'merchandiser', 'بروموتر', 'بنوك', 'بنك', 'تيلر', 'teller', 'banking', 'صرافة', 'شئون قانونية', 'شؤون قانونية',
  'ترجمة', 'translation', 'مدرب', 'مدربة', 'كوتش', 'جيم', 'سباحة', 'منقذ', 'دكتور', 'دكتورة', 'اسنان', 'معمل', 'معمل تحاليل', 'تخاطب', 'خدمة اجتماعية', 'ميك اب', 'ميكب', 'تجميل', 'مصور', 'مصورة', 'تصوير', 'photography', 'photographer',
  'فويس اوفر', 'اذاعة', 'ممثل', 'ممثلة', 'تمثيل', 'موديل', 'موسيقي', 'بيطري', 'صياد', 'دراي كلين', 'صيانة موبايلات', 'صيانة كمبيوتر', 'محصل', 'تحصيل', 'بحار', 'ملاحة', 'ترسانة', 'الومنيوم', 'زجاج', 'رخام', 'مطبعة',
  'كيميائي', 'كيماويات', 'مساح', 'جمارك', 'مستخلص جمركي', 'teaching', 'teacher']);
/** The customer's own name for work Sanad does not search: «تمريض في مستشفى». Null when it is lost inside a long sentence. */
export function closedField(text: string): string | null {
  const wish = /^\s*(?:و\s?)?(?:أنا|انا|بنت|شاب|بشتغل|شغال|شغالة|كنت|عايز|عايزة|عايزه|عاوز|عاوزة|عاوزه|محتاج|محتاجة|محتاجه|بدور على|بدوّر على|ادور على|على|شغل|وظيفة|وظيفه)\s+/u;
  const strip = (part: string): string => { let one = part.replace(/[*_~`"«»]/gu, '').trim(); while (wish.test(one)) one = one.replace(wish, ''); return one; };
  const parts = text.split(/[،,؛;.\n]+|\s(?:من غير|بدون|و?خبرة|و?خبره|بخبرة|بخبره|و\s?(?=عندي|معايا|ساكن|عايز|عاوز|محتاج))(?=\s)|\s(?=\p{Nd})/u).map(strip)
    // «تمريض في القليوبية»: the place is told apart; «تمريض في مستشفى» is the work itself.
    .map(one => { const [work, ...rest] = one.split(/\s(?:في|ف)\s/u); return rest.length && customerPlace(rest.join(' ')).place ? work.trim() : one; })
    .map(one => { const words = one.split(/\s+/u); while (words.length > 1 && customerPlace(words.at(-1)!).place) words.pop(); return words.join(' '); });
  const part = parts.find(one => one && (outsideCurrentFields(one) || closedJob(one)) && one.split(/\s+/u).length <= 4);
  return part && !/[?؟\p{Nd}]/u.test(part) ? part : null;
}

export function saidMilitary(text: string): MilitaryStatus | null {
  const value = loose(text);
  if (has(value, 'بنت|انثي|انسه|ست|مش منطبق')) return 'not_applicable';
  if (/موقت/u.test(value)) return 'temporary_exemption';
  if (/(?:^| )(?:م?عفي|معاف\S?|اعف\S*|وحيد)/u.test(value)) return 'exempted';
  if (/(?:^| )(?:م[وؤ]جل\S?|تاجيل|لسه طالب)/u.test(value)) return 'postponed';
  return /(?:^| )(?:اديت\S*|اد[اي]ء?|خلصت\S*|خدمت|انهيت|مودي|قدوه حسنه)(?: |$)/u.test(value) ? 'completed' : null;
}

/** Nothing that could be an answer about themselves: a lone number or sign, «مش فاهمة», «مساعدة», «اه». */
export const saysNothing = (text: string): boolean => !/\p{L}{2}/u.test(text)
  || /^(?:(?:انا )?مش (?:عارف|فاهم|فاكر)\S*(?: حاجه)?|مساعده|ساعدني|ساعديني|رجوع|ارجع|الغاء|حاضر|ماشي|اوك|اوكي|ok|okay|yes|no|اه|ايوه|ايوا|نعم|تمام|طيب|طب|يلا|معرفش|مش واضح|ها|م{2,}|وبعدين|وضحلي|(?:ال)?خطوه (?:ال)?جايه|اي حاجه|فودافون كاش|انستاباي|instapay|فيزا|اشترك|هشترك|عايز\S? اشترك|subscribe|help|غيرت رايي|خليها بعدين|محدش (?:بي)?رد)$/iu.test(loose(text));
/** «عايز اعدل السي في», «ضيف كورس» in the middle of the questions: the whole CV comes to them for review later. */
export const wantsEdit = (text: string): boolean => /^(?:(?:ممكن|عايز\S?|عاوز\S?|محتاج\S?|من فضلك|لو سمحت\S?) )*(?:ا?ضيف\S*|تضيف\S*|زود\S*|شيل\S*|امسح|احذف|ا?عدل\S*|ا?غير|ا?صحح)(?: (?:ال|في|علي))*(?: \S+)? ?(?:ال)?(?:cv|سي في|سيفي|سيره|خبر\S*|كورس\S*|دوره|مهار\S*|شهاد\S*|اسم|رقم|تاريخ|بيانات|مسمي|لغه|تعليم|موهل|مشروع|حاجه|شغل)(?: |$)/u.test(loose(text));
/** «آية محمد», «صباح فؤاد»: a woman's name before it is «إيه» or a greeting (Dec 29: neither could ever answer «اسمك إيه؟»). Read as any other name. */
export const plainNames = (text: string): string => text.replace(/(^|\s)آية(?=\s|$)/gu, '$1هدى')
  .replace(/(^|\s)(?:آيه|[اأ]ية)(?=\s+(?!(?:ده|دا|دى|دي|يعني|الل[يى]|ال(?:اسم|مطلوب|مشكل|فايد|فرق|شغل|خبار|اخبار|نظام|مرتب|وظيف|سبب|موضوع|كلام|حل))\S*)\p{L}{3})/gu, '$1هدى')
  .replace(/(^|\s)صباح(?=\s+(?!(?:ال(?:خير|نور|فل|ورد|ياسمين|جمال|عسل|سعاد|هنا|رضا)\S*|خير|فل|ورد|عسل)(?=\s|$))\p{L}{3})/gu, '$1هدى');
/** Three words of it that are never in a name: «مش عايز اكمل», «السلام عليكم», «عايز شغل كويس». */
export const notAName = (text: string): boolean => saysNothing(text = plainNames(text)) || /[\d@/]/u.test(text) || has(loose(text), 'بدون|سيب\\S*|فاضي\\S*|skip|pass|next|اللي|زي|عندك|عندكم|موجود|الاسم|نفسه|نفس|كده|خلي|خليه|سبق|كفايه|بلاش|ينفع|ينفعش|عادي|بعدين|خلاص|المطلوب|الملف|تخطي|مش|انا|عايز|عايزه|عاوز|عاوزه|محتاج|ممكن|ايه|فين|كام|ليه|ازاي|امتي|شكرا|عليكم|لو|شغل|وظيفه|وظايف|الشغل|في|من|علي ايه|اكتب|رقم|دفع|فلوس|غالي|اشترك|خبره|سنه|كاش|cv|لينكدان|صباح|مساء|ابعت\\S*|هتبعت\\S*');
/** «اسمي أحمد محمد», «أنا منى علي»: the name alone. */
export const nameIn = (text: string): string => text.replace(/^\s*(?:انا|أنا|اسمي|إسمي|الاسم|الإسم)\s*:?\s+/u, '').replace(/[^\p{L}\s.'-]+/gu, ' ').replace(/\s+/gu, ' ').trim();
export const namesStudy = (text: string): boolean => /دبلوم|بكالوريوس|ليسان|ثانو|اعداد|ابتدا|معهد|كليه|جامع|موهل|شهاد|ماجستير|دكتور|طالب|خريج|متخرج|تجاره|حقوق|اداب|هندس|صنايع|زراع|فني|تمريض|علوم|تربي|صيدل|سياح|حاسبات|محو|اميه|ازهر|مفيش|معنديش|معييش|معاييش|من غير|bachelor|diploma|(?:19|20)\d\d/iu.test(loose(text));
export const namesTime = (text: string): boolean => /(?:19|20)\d\d|سنه|سنين|سنوات|سنتين|شهر|شهور|اشهر|يوم|ايام|اسبوع|اسابيع|لسه|حاليا|دلوقتي|لحد|زمان|فتره|موسم|صيف/u.test(loose(text)) || Object.keys(COUNT).includes(loose(text));

/** «عايز وظايف تانية» is another list; «الوظيفة التانية» is the second one. */
const otherJobs = (text: string): boolean => /(?:^|\s)(?:وظايف|وظائف|وظيف[ةه]|حاج[ةه]|شغل|شغلان[ةه])\s+(?:تاني[ةه]?|ثاني[ةه]?|غير)(?:\s|$)/u.test(text);
const NTH = ['اولي|اول|الاولي|الاول|واحد', 'تانيه|تاني|التانيه|التاني|ثانيه|الثانيه|اتنين', 'تالته|تالت|التالته|التالت|ثالثه|الثالثه|تلاته'];
/** «الثلاثه كويسين» was taken for the third (Dec 26). */
const ALL_OF_THEM = /(?:^|(?<!(?:رقم|نمره|\S*اختيار|\S*وظيفه)) )(?:ال)?(?:تلاته|ثلاثه|تلاتة|اتنين|اثنين|كلهم|كلها|الكل|جميعهم) (?:\S+ )?(?:كويس\S*|مناسب\S*|حلو\S*|عاجب\S*|عجب\S*|تمام|ينفع\S*)(?= |$)|^(?:كلهم|كلها|الكل)$/u;
export const likesAll = (text: string): boolean => ALL_OF_THEM.test(loose(text));
const CHOOSES = /(?:^| )[وف]?(?:عا[يو]ز\S?|محتاج\S?|[هحن]?ا?ختار\S*|اخترت\S*|اختيار\S*|\S{0,3}(?:عجب|عاجب)\S*|[تي]ناسب\S*|مناسب\S*|كويس\S*|حلو\S*|احسن|افضل|[هحبا]?ا?قدم\S*|موافق\S?|نبدا|ابدا|خليك|خلينا|خليها)(?= |$)/u;
/** «تمام يعني ايه مودريتور» still asks. */
const AGREES = /(?:^| )(?:تمام|ماشي|اوكي?|ok|يلا|خلاص)(?= |$)/u;
/** They settle on one, in a longer sentence. */
const SETTLES = /(?:^| )(?:خليك|خلينا|خليها|[هحن]?ا?ختار\S*|اخترت\S*|[هحبا]?ا?قدم\S*)(?= |$)/u;
const TO_KNOW = /(?:^| )(?:عا[يو]ز\S?|محتاج\S?|حاب\S{0,2}|ممكن)(?: \S+){0,4}? (?:[اتن]?عرف\S*|[اتن]?فهم\S*|ا?سال\S*|ا?ستفسر\S*|(?:ال)?تفاصيل\S*|معلومات)(?= |$)/gu;
const ASKS_ABOUT = /(?:^| )[وف]?(?:فين|منين|انهي|انهو|ايه|كام|بكام|امتي|ازاي|ليه|هل|(?:ال)?تفاصيل\S*|معلومات (?:عن|اكتر|اكثر|تاني\S?)|[اتن]عرف\S*|ا?سال\S{0,2}|ا?ستفسر\S*|يعني اي|متاح\S?|[يت]نفع (?:ل\S+|من|لو|بدون|اي|حد))(?= |$)/u;
/** «عايز رقم 2 بس المرتب كام؟» chooses and asks. */
const commits = (text: string): boolean => menuChoice(text) !== null || !/^(?:(?:طب|طيب|هو|و) ?)*هل /u.test(loose(text)) && CHOOSES.test(loose(text).replace(TO_KNOW, ' '));
export const choosesJob = (text: string): boolean => commits(text) || AGREES.test(loose(text));
/** «رقم 2 فين في الجيزة», «ممكن رقم واحد اعرف المكان», «يعني ايه مودريتور»: a job named in a question is not the job they choose; 11 of 48 people got the price for one (Dec 25-28). */
export const asksAboutJob = (text: string): boolean => (/[?؟]/u.test(text) || ASKS_ABOUT.test(loose(text))) && !commits(text);
/** «وظيفة في الشيخ زايد لو سمحت», «عاوز شغل معاك فيها مواصلات»: a word of an ad inside a new wish. */
// `loose` drops the article, so «شغل المودريتور» (the one on their screen) is told from «شغل مودريتور» here.
export const wishesForWork = (text: string): boolean => !/(?:وظيف[ةه]|شغل|شغلان[ةه])\s+ال\S/u.test(text) && /(?:^(?:(?:لو سمحت\S?|ممكن|طيب|طب|بص) )*(?:اي )?|(?:عا[يو]ز\S?|محتاج\S?|بدور علي|نفسي في) (?:\S+ )?)(?:وظيفه|وظايف|شغل|شغلانه) (?!دي|ده|دا|رقم|اولي|تاني|ثاني|تالت|ثالث)\S|^(?:طب |طيب )?(?:مفيش|مافيش|او) (?!غير)/u.test(loose(text));
/** Which of the listed jobs they mean. `digit`: only a number, which answers the list on their screen; two numbers are `many`. */
export function pickedJob(text: string, jobs: readonly GuidedJob[]): { at: number; digit: boolean; named?: true } | 'many' | null {
  const value = withoutAge(loose(text)).replace(/(?:^| )ساعه \d{1,2}(?= |$)/gu, ' ').replace(/\s+/gu, ' ').trim(), alone = menuChoice(text);
  if (alone) return alone <= jobs.length ? { at: alone - 1, digit: true } : null;
  if (value.split(' ').length > 10 || /[?؟]/u.test(text) || /(?:^| )(?:مش|غير|ولا|بلاش)(?: |$)/u.test(value) || has(value, '\\d{1,2} ?(?:سنه|سنين|شهور|الاف)|سنه|مره')) return null;
  if (otherJobs(text) || has(value, 'درجه|رخصه|رخصتي|(?:ال)?(?:ثانوي|اعدادي|ابتدايي|ابتدائي)')) return null;
  if (jobs.length > 1 && ALL_OF_THEM.test(value)) return 'many';
  const numbers = [...new Set([...value.matchAll(/(?<![\da-z])([1-9])(?![\da-z])/giu)].map(m => +m[1]))].filter(n => n <= jobs.length);
  if (numbers.length > 1) return 'many';
  if (numbers.length === 1) return { at: numbers[0] - 1, digit: false };
  const someone = value.replace(/(?:^| )(?:جنب|مع|عند|اي|كل|لاي) واحد\S?(?= |$)/gu, ' '); // «عايز انزل جنب واحد بيسوق»
  const nth = NTH.flatMap((words, i) => i < jobs.length && has(someone, `(?:و|ال)?(?:${words})`) ? [i] : []);
  if (nth.length > 1) return 'many';
  if (nth.length === 1) return { at: nth[0], digit: false };
  // «سيتي ستارز»: a word that only one of the ads has.
  const names = jobs.map(job => new Set(loose(`${job.titleAr} ${job.employerAr ?? ''}`).split(' ').filter(word => word.length > 2 && !/^(?:شركه|مطلوب|موظف|وظيفه|عمال|عامل|شغل)$/u.test(word))));
  const hits = names.flatMap((words, i) => value.split(' ').some(word => words.has(word) && names.every((other, j) => j === i || !other.has(word))) ? [i] : []);
  return hits.length === 1 && (value.split(' ').length <= 6 || SETTLES.test(value)) ? { at: hits[0], digit: false, named: true } : null;
}

const NOUN = '(?:ال)?(?:اختيار|خيار|طريقه|وظيفه|رقم|نمره)', NUMBER = ['1|(?:ال)?(?:اولي|اول|واحد)', '2|(?:ال)?(?:تانيه|تاني|ثانيه|اتنين)', '3|(?:ال)?(?:تالته|تالت|ثالثه|تلاته)', '4|(?:ال)?(?:رابعه|رابع|اربعه)'];
/** The number in the words of our own lists: «الاختيار الاول», «رقم الاختيار 1», «الطريقة التانية» (the first real customer, 2026-12-25). */
export function saidNumber(text: string): 1 | 2 | 3 | 4 | null {
  const value = loose(text.replace(/[\uFE0F\u20E3*:.]/gu, ' ')).replace(/\s+/gu, ' '), at = NUMBER.findIndex(words => new RegExp(`^(?:(?:عايز|عاوز|اختار|اخترت|هختار)\\S{0,2} )?(?:${NOUN} ){0,2}(?:${words})(?: (?:${words}))?$`, 'u').test(value));
  return at < 0 ? null : at + 1 as 1 | 2 | 3 | 4;
}
/** «مع دكتور في عيادة», «شغل في عيادة»: the desk of a clinic, which is a job Sanad searches; a nurse, a lab or a doctor is not. */
export const clinicDesk = (text: string): boolean => { const value = loose(text);
  return !/تمريض|ممرض|اسنان|اشعه|معمل|تحاليل|صيدل|علاج|حكيم|(?:^| )(?:انا|شغال|بشتغل) (?:دكتور|طبيب)|(?:^| )فني/u.test(value)
    && has(value, '(?:مع|عند|مساعد\\S{0,3}|سكرتير\\S{0,3}) (?:ال)?(?:دكتور|دكتوره|طبيب|طبيبه|دكاتره)|في (?:ال)?(?:عياده|عيادات)'); };

/** What people ask before they agree to anything. No model may read them yet, so each of these has its own fixed answer (`say.askedAr`);
 * they used to get the last prompt again and nothing else (tried on the simulator, 2026-12-25). The first that fits wins. */
const JOBS = '(?:ال)?(?:وظايف|وظيفه|وظيفة|شغل|اعلانات|اعلان|فرص|دي|ده|دول)', PAY = '(?:ه|ب|ن|ه ?ن)?(?:ا)?(?:دفع|شترك|حول)\\S{0,3}', GOT_WORK = '(?:ا?شتغل|ا?قبض|\\S?لاقي|\\S?ستلم|ا?تعين|ا?تقبل|شغل|تعيين|قبض)\\S*';
const ASKED: readonly (readonly [Asked, string])[] = [
  ['who_applies', '(?:ه|ب|ح)(?:ت|ن)?قدم(?:ولي|لي|وا|و)\\S*|(?:مين|انتو|انتوا|انتم|انت) (?:اللي )?(?:ه|ب|ح)\\S{0,2}قدم\\S*|(?:ه|ب|ح)?ا?قدم (?:\\S+ )?(?:انا|بنفسي) ولا (?:انتو|انتوا|انتم|انت)'],
  ['pay_later', `(?:${PAY}|دفع|فلوس|مبلغ|حساب) (?:\\S+ )?(?:لما|بعد ما|بعد|اول ما) (?:\\S+ )?${GOT_WORK}|(?:لما|بعد ما|اول ما) ${GOT_WORK} (?:\\S+ ){0,2}${PAY}`],
  ['in_parts', '(?:ال)?(?:قسط|تقسيط|اقساط)|نص (?:ال)?(?:مبلغ|فلوس|تمن)|جزء من (?:ال)?(?:مبلغ|فلوس)|علي (?:دفعتين|مرتين|قسطين|دفعات)'],
  ['why_pay', `(?:ليه|عشان ايه|علي ايه|مقابل ايه) (?:\\S+ )?${PAY}|${PAY} (?:\\S+ ){0,2}(?:ليه|علي ايه|مقابل ايه)|(?:ال)?(?:فلوس|مبلغ) (?:\\S+ )?(?:ليه|علي ايه|مقابل ايه|بتاعه ايه)|(?:ا|ه|هن|ب)?(?:دور|قدم|بحث)\\S? (?:\\S+ ){0,2}(?:لوحدي|بنفسي|مع نفسي)|(?:ه|ب)?ا?ستفيد\\S* (?:\\S+ )?(?:ايه|اي)|(?:ايه|اي) (?:ال)?(?:فايده\\S*|استفاده|مميزات\\S*|فرق)`],
  ['few_jobs', `(?:لو|اذا|افرض) (?:\\S+ ){0,2}(?:مجاش|ماجاش|مجتش|موصلش\\S*|ماوصلش\\S*|موصلنيش|ماوصلنيش|ملقتش|ملقيتش|ملقيتوش|ملقتوش|مفيش|مبعتوش|اقل) (?:\\S+ )?(?:وظايف|وظيفه|شغل|حاجه|\\d)`],
  ['not_hired', '(?:لو|اذا|افرض) (?:\\S+ ){0,2}(?:ما?تعينتش|ما?تقبلتش|ما?شتغلتش|رفضوني|اترفضت|ما?توفقتش|محدش (?:كلمني|رد|اتصل)|شركه (?:رفضت\\S*|مردتش))'],
  ['accepted', '(?:كده )?(?:اتقبلت|قبلتوني|اتعينت)|(?:ه|ح)(?:يكلموني|يتواصلوا|يتصلوا|يردوا)|(?:ه|ح)(?:اشتغل|شتغل|ابدا|بدا|ستلم|استلم) (?:\\S+ )?امتي|امتي (?:ه|ح)(?:اشتغل|شتغل|ابدا|بدا|ستلم|استلم)'],
  ['source', `(?:ب|ل)?(?:ت|م)?(?:جيب|لاقي|جبت|جايب|لقيت)\\S* (?:\\S+ ){0,3}(?:منين|من فين)|${JOBS} (?:\\S+ ){0,2}(?:منين|من فين|مصدرها|مصدرهم)|مصدر ${JOBS}`],
  ['real', `${JOBS} (?:\\S+ ){0,2}(?:بجد|حقيقي\\S*|وهمي\\S*)|لسه (?:\\S+ )?(?:متاح|موجود|فاضي)\\S*`],
  ['benefits', '(?:ال)?(?:تامين|تامينات|معاش|اجازه|اجازات|عقد|عقود|بدلات|حوافز|بونص|مقابله|مقابلات|انترفيو)'],
  ['steps', '(?:ايه|اي) (?:ال)?(?:مطلوب|خطوات)(?! (?:في|ل))|(?:ال)?مطلوب مني (?:ايه|اي)|^(?:ال)?مطلوب (?:ايه|اي)'],
  ['experience', '(?:لازم|شرط|مطلوب|محتاج\\S*|بشرط) (?:\\S+ )?(?:ال)?خبره|(?:معنديش|ماعنديش|مفيش|من غير|بدون|ماليش|مليش) (?:اي )?خبره (?:\\S+ ){0,2}(?:ينفع|عادي|ممكن|هتقبل|اقدم)|(?:ينفع|عادي|ممكن) (?:\\S+ ){0,2}(?:من غير|بدون) خبره'],
];
const MONEY_BACK = '(?:ا|ه|ن)?(?:سترد|سترجع|ستعيد)\\S*|استرداد|استرجاع|(?:ت|ب|ه)?(?:ت|ي)?رجع\\S* (?:\\S+ )?(?:فلوس\\S*|مبلغ)';
export function asked(text: string): Asked | null {
  const value = loose(text), question = isQuestion(text) || has(value, 'ينفع|ممكن|ولا|لازم|منين|ليه') || /^(?:هو )?(?:في|فيه|لو|اذا) /u.test(value);
  if (!question || value.split(' ').length > 14) return null;
  if (has(value, MONEY_BACK)) return 'refund';
  // «ايه الفرق بين الأسبوع والشهر؟» is about the plans.
  return ASKED.find(([name, words]) => has(value, words) && !(name === 'why_pay' && has(value, '(?:ال)?(?:اسبوع|شهر|باقه|باقات|مدتين)')))?.[0] ?? null;
}
/** «المرتبات دي قليلة عليا», «عايز مرتب أعلى»: with no number, so the next question is the number. */
export const paysTooLittle = (text: string): boolean => {
  const value = loose(text);
  return value.split(' ').length <= 9 && !/\d{3}/u.test(value)
    && has(value, '(?:ال)?(?:مرتب|مرتبات|مرتبها|مرتبهم|راتب|رواتب|قبض) (?:\\S+ ){0,2}(?:قليل\\S*|ضعيف\\S*|صغير\\S*|واطي\\S*|وحش\\S*|تعبان\\S*|مش (?:كفايه|مناسب\\S*|حلو\\S*|كويس\\S*|هيكفي\\S*|بيكفي\\S*)|(?:ال)?(?:اعلي|اكبر|احسن|ازيد|اكتر))|(?:فلوس|فلوسهم) قليل\\S*');
};
const CV = '(?:ال)?(?:cv|سيفي|سيره ذاتيه|سيره|لينكدان|لينكد ان|لينكد|linkedin)';
/** «مش محتاج CV», «عايز الوظيفة من غير سي في»: a no to the CV is not an order for one. */
export const withoutCv = (text: string): boolean => has(loose(text), `(?:مش|مو|بلاش|من غير|بدون|ولا) (?:(?:عايز|عاوز|محتاج|لازم|طالب|هعمل|عامل)\\S? )?(?:اعمل |تعملولي )?${CV}`);

export function adQuestion(text: string): AdQuestion | 'contact' | 'payer' | null {
  const value = loose(text), short = value.split(' ').length;
  if (short > 14 || !isQuestion(text) && !ASKS_ABOUT.test(value) && short > 3) return null;
  if (has(value, '(?:انا|احنا) (?:اللي )?(?:ه|ها)?(?:دفع|ادفع|ندفع)|(?:ه|ها)(?:دفع|ادفع) (?:انا|لمين)')) return 'payer';
  if (/(?:^| )(?:اسم (?:ال)?شركه|(?:انهي|اي) شركه|(?:ال)?شركه (?:\S+ )?(?:ايه|مين|اسمها))(?: |$)/u.test(value)) return 'employer';
  if (/اتواصل|تواصل|اكلمهم|اتصل بيهم|(?:^| )(?:ا|ه|ها)?(?:قدم|تقديم) (?:ازاي|فين|عليها ازاي)|ازاي (?:اقدم|قدم)|لينك|رقمهم|رقم (?:ال)?(?:شركه|تليفون|اعلان)|(?:^| )(?:ممكن|هات|ابعت\S*) (?:ال)?رقم ال(?!اول|تان|ثان|تالت|ثالث)\S/u.test(value)) return 'contact';
  if (has(value, '\\S{0,2}(?:مرتب|راتب|مرتبات|مرتبها|مرتبهم|قبض|القبض|يوميه)')) return 'salary';
  if (has(value, '(?:ال)?(?:سن|عمر)')) return 'age';
  if (has(value, '(?:ال)?(?:مواعيد|ميعاد الشغل|ساعات|شيفت|شيفتات|ورديه|ورديات|دوام)|كام (?:ساعه|يوم)')) return 'hours';
  if (has(value, '(?:ال)?(?:موهل|مؤهل|موهلات|شهاده)')) return 'degree';
  if (/اخر ميعاد|ميعاد (?:ال)?تقديم|اخر يوم/u.test(value)) return 'deadline';
  return has(value, '(?:ال)?(?:عنوان|مكان|مكانها|مكانهم|عنوانها)|فين|انهي (?:حته|منطقه|مكان|مدينه|محافظه)') && (short <= 6 || /(?:^| )(?:رقم \S|(?:ال)?وظيفه (?:ال|\d))/u.test(value)) ? 'place' : null;
}

/** Housing, transport and hours (#170): the search never looks at them, so the wish gets that answer and no promise. */
export const notSearched = (text: string): boolean => has(loose(text), '(?:و|ب|ل)?(?:ال|لل)?(?:سكن|اقامه|مبيت|مواصلات|مواعيد|شيفت|شيفتات)');
/** The same wish next to a field or a place: «نظافة في الجيزة فيه سكن». «السكن القاهرة» says where they live. */
export const alsoWantsHousing = (text: string): boolean => has(loose(text), '(?:و)?(?:فيه|فيها|فيهم|معاه|مع|موفر|متوفر|يوفر|بيوفر|توفر|شامل|يكون|عايز\\S?|عاوز\\S?|محتاج\\S?) (?:ال)?(?:سكن|اقامه|مبيت|مواصلات)');
export const wantsNone = (text: string): boolean => {
  const value = loose(text);
  return value.split(' ').length <= 9 && !/[?؟]/u.test(text)
    && (otherJobs(text) && !searchChoices(text).field || /(?:^| )ولا ?(?:وظيفه|واحده|واحد|حاجه|اي وظيفه)(?: |$)/u.test(value) || /^(?:لا |للاسف )*(?:مفيش|مافيش)(?: (?:حاجه|وظيفه|ولا واحده|وظايف))?(?: (?:مناسبه?|عاجباني|عجبتني|تناسبني))?(?: ليا)?$/u.test(value)
      || /(?:^| )(?:مش|مو) (?:مناسب\S*|عاجبني|عاجباني|عاجبيني|عايز\S? (?:دول|دي|الوظايف دي))(?: |$)/u.test(value) || /(?:^| )(?:معجبتنيش|معجبنيش|ماعجبتنيش|مينفعوش|ماينفعوش|مينفعنيش|متنفعنيش)(?: |$)/u.test(value) || /^(?:عايز\S? |شوف |هات )?(?:وظايف|حاجه|غيرهم|غيرها|شغل) (?:تاني|تانيه|غيرهم|غيرها|غير دول|غير دي)$/u.test(value));
};
/** «نوع الشغل مش مناسب»: the reason is in it, so the next question is the work they want. */
export const wrongKind = (text: string): boolean => /(?:^| )(?:نوع (?:ال)?(?:شغل|شغلانه|شغلانات|وظايف|وظيفه)) (?:\S+ )?(?:مش|مو|غير) /u.test(loose(text)) && !searchChoices(text).field;
/** «رقم 2 بعيدة عليا» turns the second one down. */
export const farForMe = (text: string): boolean => tooFar(text) && !/(?:^| )(?:مش|ولا|غير) (?:\S+ )?بعيد/u.test(loose(text)) && (!commits(text) || /(?:^| )(?:بس|لكن) (?:\S+ )?بعيد/u.test(loose(text)));
export const tooFar = (text: string): boolean => /(?:^| )(?:بعيد|بعيده|بعاد|بعيدين|المسافه|مسافه)(?: |$)/u.test(loose(text));
/** «تبلغوني إزاي لما يجيلكم شغل؟», «لما ينزل إعلان لازم أدفع؟» ask about it; «ممكن تبلغني لما ينزل شغل؟» wants it. */
const ASKS_HOW = /(?:^| )[وف]?(?:كام|بكام|ايه|فين|ازاي|امتي|مين|منين|ليه|هل|[اهن]?دفع|[اهن]?شترك|فلوس|بفلوس|باشتراك)(?= |$)/u;
/** «عرفني المرتب كام» asks for the pay, not to hear about jobs. */
export const wantsWatch = (text: string): boolean => !ASKS_HOW.test(loose(text)) && /(?:^| )(?:بلغني|بلغيني|ابلغني|بلغوني|(?:عرفني|عرفيني)(?! (?:ال(?!جديد)|رقم|اسم|عنوان|تفاصيل|مرتب|مكان))|ابعتلي لما|قولي لما|لما ينزل)(?: |$)/u.test(loose(text));
/** «مش عارف», «اللي تشوفه», «أي مرتب»: they leave it to us. */
export const noMatter = (text: string): boolean => !isQuestion(text) && !has(loose(text), 'ايه|كام|بكام|فين|ازاي|ليه|امتي') && /^(?:(?:طيب|والله|يا فندم) )*(?:(?:انا )?مش عارف\S*|معرفش|عادي|اللي (?:تشوف\S*|يجي|موجود|متاح)|اي (?:حاجه|مرتب|مبلغ|رقم|مكان|محافظه)|مش (?:مهم|فارق\S*|هتفرق)|حسب \S+)(?: \S+){0,3}$/u.test(loose(text));
/** One word in common, without its «ال» and «و». */
export const sameTrade = (one: string, other: string): boolean => { const words = (text: string): string[] => loose(text).split(' ').map(word => word.replace(/^(?:وال|ال|و)(?=\S{3})/u, '')).filter(word => word.length > 2), known = words(other); return words(one).some(word => known.includes(word)); };
/** «ابعتلي لما ينزل حاجة» under a list they do not want, or «بلّغني» alone, our own word for it (heard once as asking for a person). «عرّفني المرتب» there is a question. */
export const asksToWatch = (text: string): boolean => !ASKS_HOW.test(loose(text)) && (/^(?:(?:طيب|تمام|ماشي|خلاص|لا|يبقي) )*(?:بلغني|بلغيني|ابلغني|بلغوني)(?: (?:ممكن|لو سمحت\S?|بقي))?$/u.test(loose(text)) || (wantsWatch(text) || /(?:^| )[وف]?[تب]?(?:بلغ|ابلغ|عرف|ابعت|بعت|قول|كلم|نبه|راسل)\S*(?= |$)/u.test(loose(text))) && /(?:^| )(?:لما|اول ما|لو|ساعه ما) (?:\S+ ){0,2}(?:ينزل|نزل|نزلت|تنزل|يجي|(?:يجي|جا|ينزل|يظهر)ل?(?:ك|كم|كو|كوا)|تلاقي|تلاقوا?|لقيت|لقيتوا?|يظهر|يبقي في|يكون في)(?= |$)/u.test(loose(text)));
export const wantsPlans = (text: string): boolean => /(?:^| )(?:باقات|باقه|الباقات|الباقه|مده اطول|فتره اطول|اكتر من اسبوع|مدد|المدد)(?: |$)/u.test(loose(text));
export const writeItForMe = (text: string): boolean => /(?:^| )(?:اكتب\S{0,3} (?:انت|انتي|انتم|انتو)|انت (?:اللي )?(?:تكتب|اكتب)\S*|اكتبه|اكتبها|اكتبهم|مش عارف\S?|صعب\S?|معرفش)(?: |$)/u.test(loose(text));
export const finished = (text: string): boolean => /^(?:انا )?(?:خلصت|خلاص|خلصت خلاص|خلاص كده|كده خلاص|كده تمام|تمام كده|بس كده|تم|خلصت كل حاجه|دي كل حاجه|ده كل حاجه)$/u.test(loose(text));
/** «معنديش ملف قديم», «مش لاقي السي في», «الملف ضاع». */
export const noOldFile = (text: string): boolean => NO_FILE.test(loose(text));
const NO_FILE = /(?:^| )(?:ال)?(?:ملف|cv|سيره|سيفي)(?: \S+){0,2} (?:ضاع|اتمسح|راح|مش (?:معايا|موجود|عندي))(?= |$)|(?:^| )[وف]?(?:م?ا?معنديش|ما ?عنديش|معندي|مفيش|معييش|معيش|ماليش|(?:مش|مو) (?:عندي|معايا|معاي|موجود|لاقي\S*)|ضاع|من غير|بدون)(?: \S+){0,2} \S{0,2}(?:ملف|ملفات|cv|سيره|سيفي)(?: (?:قديم|ذاتيه|جاهز))*(?= |$)/u;
const OF_A_CHOICE = /^(?:[وف]?(?:اه|ايوه|ايوا|نعم|ماشي|تمام|طيب|خلاص|اوك|ok|موافق\S?|انا|عايز\S?|عاوز\S?|حابب|حابه|افضل|احسن|اسهل|يبقي|خليها|خلينا|ه?ا?ختار|اخترت|ا?سالني|ا?سالوني|تسالني|اسئلني|سوال|ورا|بسوال|واحد|واحده|خطوه|بخطوه|مره|كل|كلها|كلهم|مع|بعض|في|ال)?(?:اسئله|اسيله)?|رساله|ابعت(?:لي|ولي|و|ه|ها|هم|هالي|هملي|لك|لكم|هولك|هولكم)?|ابعتيلي|هات\S*|ه?ا?بعت(?:لك|لكم|ه|هولك|هالك)?|اللي|بعته|بعتهولك|معايا|معاي|عندي|جاهز|بتاعي|(?:ال)?(?:ملف|cv|سيره|ذاتيه|قديم|قديمه|طريقه|اختيار)|ده|دي|بس|[123])$/u;
/** The way they want to give their data, in words. */
export function saidMethod(text: string): 1 | 2 | 3 | null {
  const value = loose(text);
  // A way named is not a way chosen: «هو لازم ابعت ملف قديم؟», «متسألنيش سؤال سؤال», «الملف القديم ضاع». Every word has to belong to the choice; «معنديش ملف قديم» may stand before another way.
  const said = value.replace(/[^\p{L}\p{N} ]/gu, ' ').replace(NO_FILE, ' ').replace(/(?:^| )(?:مش (?:عارف|بعرف|هعرف) اكتب\S*|يا \S+|لو سمحت\S?|من فضلك)(?= |$)/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (value.split(' ').length > 12 || isQuestion(text) || !said || !said.split(' ').every(word => OF_A_CHOICE.test(word))) return null;
  if (/سوال سوال|سوال ورا سوال|اسالني|اسئلني|واحد واحد|واحده واحده|خطوه خطوه/u.test(said)) return 1;
  if (/مره واحده|كلهم مع بعض|كل (?:ال)?(?:اسئله|اسيله)/u.test(said)) return 2;
  return /(?:^| )cv(?: |$)|ملف|سيره/u.test(said) && /قديم|عندي|معايا|جاهز|ابعت|هبعت|اللي بعت/u.test(said) ? 3 : null;
}
/** The lines of a description that they say they did not do. */
export function struckLines(text: string, lines: readonly string[]): number[] {
  const root = (word: string): string => word.replace(/^(?:ال|لل|وال|بال|و|ب|م|ما)(?=\S{3})/u, '').replace(/(?:ات|ين|ون|ها|هم|ه|ش)$/u, '');
  const said = new Set(loose(text).split(' ').filter(word => word.length > 3).map(root)), number = menuChoice(text);
  const score = lines.map(line => loose(line).split(' ').filter(word => word.length > 3).filter(word => said.has(root(word))).length), best = Math.max(0, ...score);
  if (best === 0) return number && number > 1 && number <= lines.length ? [number - 1] : [];
  return score.flatMap((n, i) => n === best ? [i] : []);
}
export const denies = (text: string): boolean => /(?:^| )(?:مش|لا|شيل\S*|غلط|من غير|بلاش|ماعدا|م\S{3,}ش|مكنتش|ماكنتش)(?: |$)/u.test(loose(text));

/** «لسه مشتغلتش», «ما اشتغلتش قبل كده»: no job to write down. «ما اشتغلتش غير في محل هدوم» names one. */
export const neverWorked = (text: string): boolean => { const said = normalizeLoose(text);
  return /^(?:(?:لا|لسه|لسا|انا|بصراحه|والله) )*(?:(?:ما ?|م)ا?شتغلتش|عمري ما ا?شتغلت)(?: \S+){0,3}$/u.test(said) && !/(?:^| )(?:غير|الا|بس|لكن)(?: |$)/u.test(said); };
