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
import { normalizeText } from './arabic';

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
const NONE_PHRASE = /(^|\s)(مفيش|مافيش|عنديش|معنديش|ماعنديش|معندناش|ما ?عندي|ما ?فيش|مش ?موجود|لا يوجد|ليس لدي|ليس لدى|ولا ?حاجه)(\s|$)/i;

/**
 * Both lexicons are matched against NORMALISED text.
 *
 * They used to run on the raw string while the engine normalised — so the exact
 * words the engine accepted as "I have none" were read here as real data.
 * "مفيـــش" (tatweel, which is how people actually type it for emphasis) missed
 * every pattern, and at seven characters it cleared the education check: the
 * client said they had nothing, the gate said generate, and the LLM was asked
 * to write a CV for someone with no education. That is the fabrication this
 * whole module exists to prevent.
 */
function filled(v: string | undefined): boolean {
  if (!v) return false;
  const t = normalizeText(v);
  if (t.length < 2) return false;
  return !NONE_ANSWER.test(t);
}

/**
 * Content check for the long-form fields, which also rejects a "none" said in a
 * sentence. Short answers like "Very Good" must NOT go through this — the
 * phrase matcher is deliberately only applied where a client writes prose.
 */
function filledProse(v: string | undefined): boolean {
  if (!filled(v)) return false;
  return !NONE_PHRASE.test(normalizeText(v!));
}

/** Explicit "I have none" — answered, so don't re-ask, but don't count as content. */
export function answeredAsNone(v: string | undefined): boolean {
  if (!v) return false;
  return NONE_ANSWER.test(normalizeText(v));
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
  return filledProse(d.clientExperience) && d.clientExperience!.trim().length >= MIN_EXPERIENCE_CHARS;
}

function hasEducation(d: CvDataInput): boolean {
  return filledProse(d.clientEducation) && d.clientEducation!.trim().length >= MIN_EDUCATION_CHARS;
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
  return !/\b(19|20)\d{2}\b|[٠-٩]{4}/.test(d.clientExperience);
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
  if (!filled(d.clientEmail) && !filled(d.clientPhone)) {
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
  const satisfiedBlocking = BLOCKING_CHECKS - blocking.length;
  const softPortion =
    softApplicable > 0 ? ((softApplicable - soft.length) / softApplicable) * SOFT_WEIGHT : SOFT_WEIGHT;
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
    return filled(v as string | undefined);
  });
}
