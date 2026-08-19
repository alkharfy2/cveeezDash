/**
 * Data-completeness gate for the WhatsApp smart funnel.
 *
 * Owner rule (CVEEEZ_WHATSAPP_FUNNEL_PLAN.md §5): never generate a CV from
 * incomplete data — reply asking for exactly what's missing instead.
 *
 * Why a gate at all: the generator is an LLM, and an LLM handed "Hoyam, HR
 * Specialist" and nothing else will happily invent a degree, three jobs and a
 * set of achievements. That CV then goes out under our name. So generation is
 * blocked until the minimum facts exist, and the AI asks for the named gaps
 * rather than a vague "ابعت بياناتك".
 *
 * Two tiers:
 *   - BLOCKING  — without these there is no CV to write. Generation refuses.
 *   - SOFT      — the CV is publishable without them but measurably weaker.
 *                 Generation proceeds and the client is told what stayed thin.
 *
 * Reads the SAME field names as `Task` (src/lib/types/task.ts) so the funnel,
 * the designer UI and the generator all agree on one shape.
 */

import type { Experience } from '@/lib/types/task';
import { normalizeText, normalizeLoose } from './arabic';

/** Subset of Task the gate needs — accepts a partial task or raw funnel vars. */
export interface CvDataInput {
  clientName?: string;
  clientJobTitle?: string;
  clientEmail?: string;
  clientPhone?: string;
  clientEducation?: string;
  clientExperience?: string;
  clientExperienceList?: Experience[];
  clientSkills?: string;
  clientLinkedIn?: string;
  clientCountry?: string;
  /**
   * The client's field, from the opening discovery question.
   *
   * Carried through to the generator's fact whitelist — the discovery question
   * is justified as "the answer materially improves the CV", and collecting it
   * without wiring it through would have made that justification false.
   */
  clientIndustry?: string;
  /** Free-text answers the funnel collected but hasn't mapped to a field yet. */
  englishLevel?: string;
  achievements?: string;
  /**
   * The professional summary as it appears on the client's OWN CV.
   *
   * Raw material for the writer, never copied onto the generated CV. The client
   * is paying for a better summary than the one they already have, and
   * `to-profile` still refuses to put one on the page that no human approved.
   * Before this field existed the richest paragraph in the source document was
   * read and then dropped on the floor.
   */
  clientSummary?: string;
}

export type GapSeverity = 'blocking' | 'soft';

export interface DataGap {
  field: keyof CvDataInput | 'experienceDates';
  severity: GapSeverity;
  /** Arabic question the AI asks the client — specific, answerable in one line. */
  ask: string;
}

export interface CompletenessResult {
  canGenerate: boolean;
  /** 0-100, soft gaps included — drives the "قوة السيرة" indicator. */
  score: number;
  blocking: DataGap[];
  soft: DataGap[];
  /** Ready-to-send Arabic message listing the gaps, or null when nothing is missing. */
  message: string | null;
}

/**
 * Free-text experience needs enough for a role AND a place ("HR at Sudatel").
 * Education does NOT: a degree name alone is a real answer — "BSc", "بكالوريوس",
 * "ثانوية عامة". An earlier 10-char floor on both silently rejected "BSc 2020"
 * and would have blocked generation for legitimate fresh graduates.
 */
const MIN_EXPERIENCE_CHARS = 8;
const MIN_EDUCATION_CHARS = 3;

/**
 * Scoring weights. Blocking checks carry most of the score because a CV missing
 * a job title is not "75% done" — it's unusable. Keep these in sync with the
 * number of checks actually performed in checkCompleteness().
 */
const BLOCKING_CHECKS = 4; // name, job title, experience-or-education, contact
const SOFT_CHECKS = 6;     // dates, skills, english, linkedin, achievements, country
const BLOCKING_WEIGHT = 60;
const SOFT_WEIGHT = 40;

/**
 * "I have none" / "that's everything" — an ANSWER, not content.
 *
 * `خلاص` and `تمام` are in here because the flow's own optional-extras question
 * literally instructs the client to type them ("ولو مفيش اكتب خلاص"). Without
 * them, the word the client was TOLD to send was treated as real data and would
 * have been printed on their CV as an achievement.
 */
const NONE_ANSWER = /^(لا|مفيش|مافيش|مفيشي|مفيش حاجه|مافيش حاجه|معنديش|ماعنديش|معندناش|ماعندناش|ما ?عندي|ما ?فيش|مش ?موجود|مش ?موجوده|لا يوجد|ليس لدي|ليس لدى|خلاص|تمام|كده تمام|ولا حاجه|none|no|nothing|n\/a|na)$/i;

/**
 * A "none" answer with words around it — "لا مفيش والله", "مفيش خبرات".
 *
 * The anchored form above only catches the bare token, so "مفيش خبرات" sailed
 * through as real experience content and would have been printed on the CV.
 * Applied ONLY to the long-form fields (experience, education): a bare "تمام"
 * in `englishLevel` is a none-answer, but "تمام" appearing inside a longer
 * sentence usually is not.
 */
const NONE_PHRASE = /(^|\s)(مفيش|مافيش|عنديش|معنديش|ماعنديش|معندناش|ما ?عندي|مش ?عندي|مش ?معايا|ما ?فيش|مش ?موجود|لا يوجد|ليس لدي|ليس لدى|ولا ?حاجه)(\s|$)/i;

/**
 * "I don't know" — an answer, and one that must NEVER be printed.
 *
 * Separate from the "I have none" lexicon because it means something different:
 * the client HAS a job title, they just did not tell us. Both are equally fatal
 * if stored: the generator was handed "لا أعرف" as a job title and invented one
 * around it.
 */
const DONT_KNOW = /(^|\s)(لا ?اعرف|مش ?عارف|مش ?عارفه|معرفش|ما ?اعرفش|مش ?فاكر|مش ?متاكد|مش ?عارف اقول ايه)(\s|$)/i;

/** Global twins of the two phrase lists, used to strip them out — see isNoneish. */
const NONE_PHRASE_G = new RegExp(NONE_PHRASE.source, 'gi');
const DONT_KNOW_G = new RegExp(DONT_KNOW.source, 'gi');

/**
 * Every "not real content" test, in one place, applied to EVERY field.
 *
 * The phrase and don't-know matchers used to run only on the long-form fields,
 * on the theory that a bare word inside a sentence is usually real. That was
 * wrong in the one direction that costs money: `clientEmail = "معنديش إيميل"`
 * satisfied the contact check AND was whitelisted as a fact, so the CV shipped
 * with the client's email printed as "معنديش إيميل". None of these phrases
 * appear inside a legitimate name, title, skill or qualification.
 */
/**
 * How much real text has to survive after the refusal is removed before the
 * answer counts as content rather than a refusal.
 *
 * "مفيش، خريج جديد" leaves "خريج جديد" (9) — still a refusal, they are telling
 * us they have no jobs. "مش عندي خبرات كتير بس اشتغلت فودافون من ٢٠١٩" leaves
 * ~29 — that is a work history.
 */
const MIN_RESIDUAL_LETTERS = 15;

function isNoneish(normalized: string): boolean {
  // Tested against PUNCTUATION-STRIPPED text too. Both patterns need `\s` or
  // end-of-string after the keyword, and people punctuate: "مفيش، خريج جديد",
  // "مفيش!", "مفيش.". A comma is not whitespace, so those sailed through as
  // REAL work experience. But the original normalised form is also tested,
  // because stripping punctuation turns "N/A" into "n a", which matches nothing.
  const loose = normalizeLoose(normalized);
  if (NONE_ANSWER.test(normalized) || NONE_ANSWER.test(loose)) return true;

  const hasPhrase = NONE_PHRASE.test(loose) || DONT_KNOW.test(loose)
    || NONE_PHRASE.test(normalized) || DONT_KNOW.test(normalized);
  if (!hasPhrase) return false;

  // ⚠️ A REFUSAL ONLY COUNTS WHEN IT DOMINATES THE ANSWER.
  //
  // Applying the phrase lists to every field caught the junk it was meant to,
  // and then kept going: "مش عندي خبرات كتير بس اشتغلت فودافون من ٢٠١٩" is a
  // client telling us where they worked and since when — and it was read as "I
  // have no experience", so the gap was raised again, and again, forever. They
  // answer the same (correct) way each time and can never finish. Same for
  // "مش عارف المسمى بالظبط بس أنا محاسب", which literally states the job title.
  //
  // So strip the refusal and look at what is left: nothing meaningful means
  // they were declining, real text means they were qualifying.
  const residual = loose
    .replace(NONE_PHRASE_G, ' ')
    .replace(DONT_KNOW_G, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (residual.match(/\p{L}/gu) || []).length < MIN_RESIDUAL_LETTERS;
}

/**
 * Text content: real, and made of WORDS.
 *
 * The letter requirement is what stops the junk that cleared every other check:
 * `clientEducation = "2020"` (a client answering the qualification question with
 * just their graduation year) unblocked generation and the generator invented a
 * school; `achievements = "150000"` became "increased sales by 150,000" with no
 * basis; a mis-fielded phone number became the client's NAME; "----" and "🙂🙂"
 * passed as a job title. All of them are two or more characters and none of
 * them is a word.
 *
 * Matched against NORMALISED text — the lexicons used to run on the raw string
 * while the engine normalised, so "مفيـــش" (tatweel, which is how people
 * actually type it for emphasis) missed every pattern and cleared the education
 * check at seven characters.
 */
function filled(v: string | undefined): boolean {
  if (!v) return false;
  const t = normalizeText(v);
  if (t.length < 2) return false;
  if (!/\p{L}/u.test(t)) return false;
  return !isNoneish(t);
}

/**
 * A phone number is the one field whose content is DIGITS, so `filled` would
 * reject every valid value. Splitting it out rather than loosening `filled` for
 * everyone: this field is also the reason the contact check passes for the many
 * clients here who have no email at all, so getting it wrong blocks the funnel
 * for all of them.
 */
function filledPhone(v: string | undefined): boolean {
  if (!v) return false;
  // normalizeText already maps Arabic-Indic digits to ASCII, so "٠١٠٢٩٠١٠٧٧٨"
  // survives the \D strip below.
  const t = normalizeText(v);
  if (isNoneish(t)) return false;
  const digits = t.replace(/\D/g, '');
  if (digits.length < 8) return false;
  // MOSTLY digits, not merely containing enough of them. "اتصل بعد الساعة ٥
  // رقمي 01029010778" has eleven digits and is a sentence — and this value is
  // printed verbatim as the contact number on a CV somebody paid for.
  return digits.length / t.replace(/[\s+()-]/g, '').length >= 0.8;
}

/** Explicit "I have none" — answered, so don't re-ask, but don't count as content. */
export function answeredAsNone(v: string | undefined): boolean {
  if (!v) return false;
  return isNoneish(normalizeText(v));
}

function hasAnyExperience(d: CvDataInput): boolean {
  // CONTENT, not length. Checking `.length` alone let a list built from a
  // one-word answer — [{ jobTitle: 'HR' }], no company, no dates — satisfy the
  // blocking experience check, so the generator was handed a single word and
  // asked for a work history. It filled in the employers.
  if (d.clientExperienceList?.some((e) => filled(e.jobTitle) || filled(e.companyName))) return true;
  // `filled()` FIRST, then length. Checking length alone let "مش موجود"
  // (9 chars) satisfy the experience check and "مفيش" (4) satisfy education —
  // so a client who answered "I have neither" unblocked generation with zero
  // real data, and the anti-hallucination gate waved through exactly the case
  // it exists to stop.
  return filled(d.clientExperience) && d.clientExperience!.trim().length >= MIN_EXPERIENCE_CHARS;
}

function hasEducation(d: CvDataInput): boolean {
  return filled(d.clientEducation) && d.clientEducation!.trim().length >= MIN_EDUCATION_CHARS;
}

/**
 * Experience entries missing a start date. Dates are the single most-chased
 * field in real threads ("سوداتل من ٢٠١٦ إلى ٢٠١٩ ما بتذكر الشهر") — year alone
 * is enough, so we only flag entries with no year at all.
 */
function experienceMissingDates(d: CvDataInput): boolean {
  const list = d.clientExperienceList;
  if (list?.length) return list.some((e) => !e.startYear?.trim());
  if (!d.clientExperience) return false;
  // A YEAR, not any four digits. `[٠-٩]{4}` unanchored matched the "١٢٣٤" inside
  // "راتبي ١٢٣٤٥ جنيه", so a salary counted as employment dates and the date
  // gap was never raised.
  return !/\b(19|20)\d{2}\b|(١٩|٢٠)[٠-٩]{2}/.test(d.clientExperience);
}

export function checkCompleteness(d: CvDataInput): CompletenessResult {
  const blocking: DataGap[] = [];
  const soft: DataGap[] = [];

  // ── Blocking: no CV exists without these ──
  if (!filled(d.clientName)) {
    blocking.push({ field: 'clientName', severity: 'blocking', ask: 'الاسم الكامل زي ما تحب يظهر في السيرة' });
  }
  if (!filled(d.clientJobTitle)) {
    blocking.push({ field: 'clientJobTitle', severity: 'blocking', ask: 'المسمى الوظيفي اللي بتقدم عليه' });
  }
  // Experience OR education — a fresh graduate has no jobs, a career-changer
  // may skip schooling. Requiring both would block half the real clients.
  if (!hasAnyExperience(d) && !hasEducation(d)) {
    blocking.push({
      field: 'clientExperience',
      severity: 'blocking',
      ask: 'خبراتك العملية (الشركة + المسمى + من سنة لسنة) أو مؤهلك الدراسي لو لسه متخرج',
    });
  }
  if (!filled(d.clientEmail) && !filledPhone(d.clientPhone)) {
    blocking.push({ field: 'clientEmail', severity: 'blocking', ask: 'الإيميل اللي هيتحط في السيرة' });
  }

  // ── Soft: generate, but say what stayed thin ──
  //
  // Not every soft check applies to every client, so the denominator moves with
  // them. The date check is meaningless when there is no experience at all —
  // counting it as "satisfied" handed an empty submission free points and broke
  // the score's monotonicity at the bottom of the range.
  let softApplicable = SOFT_CHECKS;

  if (!hasAnyExperience(d)) {
    softApplicable--;
  } else if (experienceMissingDates(d)) {
    soft.push({ field: 'experienceDates', severity: 'soft', ask: 'سنة البداية والنهاية لكل خبرة (السنة لوحدها تكفي)' });
  }
  if (!filled(d.clientSkills)) {
    soft.push({ field: 'clientSkills', severity: 'soft', ask: 'أهم المهارات والبرامج اللي بتشتغل عليها' });
  }
  if (!filled(d.englishLevel) && !answeredAsNone(d.englishLevel)) {
    soft.push({ field: 'englishLevel', severity: 'soft', ask: 'مستوى الإنجليزي (Good / Very Good / Fluent)' });
  }
  if (!filled(d.clientLinkedIn) && !answeredAsNone(d.clientLinkedIn)) {
    soft.push({ field: 'clientLinkedIn', severity: 'soft', ask: 'لينك LinkedIn لو عندك' });
  }
  if (!filled(d.achievements) && !answeredAsNone(d.achievements)) {
    soft.push({ field: 'achievements', severity: 'soft', ask: 'أي إنجاز بأرقام (وفّرت كام؟ زوّدت كام؟ إدارة كام فرد؟)' });
  }
  if (!filled(d.clientCountry) && !answeredAsNone(d.clientCountry)) {
    soft.push({ field: 'clientCountry', severity: 'soft', ask: 'الدولة اللي هتقدّم فيها' });
  }

  // Score as a weighted completeness RATIO, not a subtraction.
  //
  // Subtracting per gap looked fine until you hand it an empty input: 4 blocking
  // + 5 soft gaps overshot 100, clamped to 0, and every badly-incomplete client
  // scored an identical 0 — the number carried no signal exactly where the UI
  // needs it most. A ratio stays monotonic across the whole range: clearing all
  // four blocking checks alone reaches 60, and the soft checks carry the rest.
  //
  // A "none" answer scores HALF. It raises no gap — we asked, they answered, and
  // re-asking would be nagging — but counting it as fully satisfied made the
  // score non-monotonic against the thing it is supposed to measure: a client
  // with no skills, no LinkedIn and no achievements scored the same as one who
  // listed all three, and "قوة السيرة" is exactly the number a moderator uses to
  // decide whether a CV is worth sending.
  const noneAnswered = [d.englishLevel, d.clientLinkedIn, d.achievements, d.clientCountry]
    .filter((v) => answeredAsNone(v)).length;
  const satisfiedBlocking = BLOCKING_CHECKS - blocking.length;
  const softSatisfied = Math.max(0, softApplicable - soft.length - noneAnswered * 0.5);
  const softPortion = softApplicable > 0 ? (softSatisfied / softApplicable) * SOFT_WEIGHT : SOFT_WEIGHT;
  const score = Math.round((satisfiedBlocking / BLOCKING_CHECKS) * BLOCKING_WEIGHT + softPortion);

  return {
    canGenerate: blocking.length === 0,
    score,
    blocking,
    soft,
    message: buildGapMessage(blocking, soft),
  };
}

/**
 * The client-facing ask. Never generic: every line names one concrete thing,
 * numbered so a client can answer "1) … 2) …" in a single message.
 */
export function buildGapMessage(blocking: DataGap[], soft: DataGap[]): string | null {
  if (blocking.length === 0 && soft.length === 0) return null;

  if (blocking.length > 0) {
    const lines = blocking.map((g, i) => `${i + 1}) ${g.ask}`).join('\n');
    return `تمام يا فندم 🤍 عشان أقدر أظبط السيرة صح، ناقصني الحاجات دي بس:\n${lines}\n\nابعتهم في رسالة واحدة وهبدأ فورًا.`;
  }

  // Soft-only: we CAN generate. Ask, but make clear it's optional — pushing
  // hard here is what turns a 5-minute flow into the 107-message thread.
  const lines = soft.slice(0, 3).map((g, i) => `${i + 1}) ${g.ask}`).join('\n');
  return `تمام، البيانات كافية وهبدأ 👌\nولو ضفت الحاجات دي هتطلع أقوى بكتير:\n${lines}`;
}

/**
 * Fields the generator is allowed to use. Anything absent here must not appear
 * in the output — the generator prompt is built from this list, and any bullet
 * that can't be traced back to one of these keys is dropped before render.
 */
export function collectedFactKeys(d: CvDataInput): string[] {
  return (Object.keys(d) as (keyof CvDataInput)[]).filter((k) => {
    const v = d[k];
    if (Array.isArray(v)) return v.length > 0;
    // The phone is the one field made of digits, and `filled` now requires a
    // letter — without this branch the client's own number would be dropped
    // from the whitelist and their CV would carry no contact number at all.
    if (k === 'clientPhone') return filledPhone(v as string | undefined);
    return filled(v as string | undefined);
  });
}
