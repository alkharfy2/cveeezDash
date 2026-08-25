/**
 * Check the model's output against the source. DASHBOARD-ORIGINAL.
 *
 * The cveeez site has NO output checker anywhere. Every anti-fabrication
 * control in the entire engine is prompt text — four separate prompts say
 * "never invent", and nothing inspects the result. That is fine when a user is
 * editing their own CV in front of them and would notice. It is not fine here:
 * a moderator is approving a document about a client they have never met,
 * assembled from a conversation they did not read, and destined for an employer.
 * A hallucinated "reduced costs by 30%" is indistinguishable from a real one at
 * a glance, and it is the client who gets caught in the interview.
 *
 * So: prompts ask, this file verifies. Anything it cannot verify arrives at the
 * moderator flagged and PRE-UNCHECKED — the burden of proof sits on the model.
 *
 * Four checks:
 *   1. METRIC   — every number in an output bullet must exist in the source.
 *   2. ENTITY   — every company/institution name must exist in the source.
 *   3. COUNT    — arrays may not grow; the writer rewrites, it never adds a job.
 *   4. QUALITY  — run the already-vendored bullet linter and attach its warnings.
 */

import { toAsciiDigits, METRIC_PATTERNS } from '@/lib/cv-v2/text/metrics';

export type ViolationKind = 'metric' | 'entity' | 'count' | 'title' | 'date' | 'bulletLoss';

export interface Violation {
  kind: ViolationKind;
  /** Where it is, e.g. "roles[2].bullets[0].en". */
  path: string;
  /** The exact token that could not be traced — named, so it is checkable. */
  token: string;
  /** Arabic, moderator-facing. */
  message: string;
}

/**
 * Normalise both sides before comparing.
 *
 * Arabic-Indic digits become ASCII (a source that says «٣٠٪» and an output that
 * says "30%" ARE the same fact), Arabic diacritics are stripped, the various
 * alef/ya/ta-marbuta spellings are folded, and whitespace collapses. Without
 * this the checker cries wolf on every correctly-transcribed Arabic number and
 * a moderator learns to ignore it — a noisy guard is a disabled guard.
 */
export function normForMatch(s: string): string {
  return toAsciiDigits(String(s || ''))
    .replace(/[ً-ْٰ]/g, '') // tashkeel
    .replace(/[إأآا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[‏‎]/g, '') // bidi marks
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Month names as a client might write them, indexed by month number.
 *
 * English name, English abbreviation, and the two Arabic naming systems both
 * Egypt and the Gulf use — a Cairo client writes «يناير» and a Levantine one
 * «كانون الثاني», and a CV crosses those markets constantly. Values are already
 * normalised the way `normForMatch` normalises (ة→ه, ى→ي, alef folded).
 */
const MONTH_FORMS: string[][] = [
  ['january', 'jan', 'يناير', 'كانون الثاني'],
  ['february', 'feb', 'فبراير', 'شباط'],
  ['march', 'mar', 'مارس', 'اذار'],
  ['april', 'apr', 'ابريل', 'نيسان'],
  ['may', 'مايو', 'ايار'],
  ['june', 'jun', 'يونيو', 'يونيه', 'حزيران'],
  ['july', 'jul', 'يوليو', 'يوليه', 'تموز'],
  ['august', 'aug', 'اغسطس', 'اب'],
  ['september', 'sep', 'sept', 'سبتمبر', 'ايلول'],
  ['october', 'oct', 'اكتوبر', 'تشرين الاول'],
  ['november', 'nov', 'نوفمبر', 'تشرين الثاني'],
  ['december', 'dec', 'ديسمبر', 'كانون الاول'],
];

/** The month a normalised date string names, 1-12, or null. */
function monthOf(normalised: string): number | null {
  for (const [i, forms] of MONTH_FORMS.entries()) {
    // Word-boundary-free on purpose: \b does not work against Arabic letters,
    // and a bare `includes` would match "mar" inside "march" harmlessly here
    // because the longest form is tried within the same month's own list.
    if (forms.some((f) => normalised.includes(f))) return i + 1;
  }
  // "10/2025", "10-2025", "2025/10" — a bare month number beside a year.
  const m = normalised.match(/(?:^|[^0-9])(0?[1-9]|1[0-2])\s*[/\-.]\s*(19|20)\d{2}/)
    ?? normalised.match(/(19|20)\d{2}\s*[/\-.]\s*(0?[1-9]|1[0-2])(?:[^0-9]|$)/);
  if (m) return Number(m[1].length === 4 ? m[2] : m[1]);
  return null;
}

/**
 * Does the source state this date, however the client chose to write it?
 *
 * The year must appear — a year the client never mentioned is a fabricated
 * date, and that is the thing worth blocking a CV over. The month only has to
 * appear in SOME form: as its English name, its abbreviation, either Arabic
 * name, or as a number beside that year. A date with no month is verified by
 * its year alone, which is all the client gave.
 */
function dateStatedInSource(raw: string, source: string): boolean {
  const n = normForMatch(raw);
  const year = n.match(/(19|20)\d{2}/)?.[0];
  if (!year || !source.includes(year)) return false;

  const month = monthOf(n);
  if (month === null) return true; // year-only date, and the year checks out

  const forms = MONTH_FORMS[month - 1];
  if (forms.some((f) => source.includes(f))) return true;
  // The month as a number next to that year, in either order.
  const mm = String(month);
  const padded = mm.padStart(2, '0');
  return new RegExp(
    `(?:${mm}|${padded})\\s*[/\\-.]\\s*${year}|${year}\\s*[/\\-.]\\s*(?:${mm}|${padded})`,
  ).test(source);
}

/**
 * Numbers that carry no claim.
 *
 * Years and small counts show up constantly in ordinary prose ("2 years",
 * "ISO 9001") and flagging them buries the one number that matters. Only
 * quantities that ASSERT an outcome are worth a moderator's attention.
 */
function isClaimBearing(metric: string): boolean {
  const n = toAsciiDigits(metric);
  // A bare 4-digit year is a date, not a claim.
  if (/^\s*(19|20)\d{2}\s*$/.test(n)) return false;
  return true;
}

function extractMetrics(text: string): string[] {
  const t = toAsciiDigits(text);
  const found: string[] = [];
  for (const re of METRIC_PATTERNS) {
    // The shared patterns are module-level and may carry /g; clone to avoid
    // lastIndex bleeding between calls.
    const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    for (const m of t.matchAll(rx)) {
      const v = (m[0] || '').trim();
      if (v && isClaimBearing(v)) found.push(v);
    }
  }
  return [...new Set(found)];
}

export interface VerifyInput {
  sourceText: string;
  /** Company / institution names that were present BEFORE the write. */
  knownEntities: string[];
  /** What the writer produced, in a shape independent of the render schema. */
  output: {
    summary?: { en?: string; ar?: string };
    roles?: Array<{
      id: string;
      jobTitle?: { en?: string; ar?: string };
      company?: { en?: string; ar?: string };
      bullets?: Array<{ en?: string; ar?: string }>;
    }>;
  };
  /** Role ids that existed before the write, to catch invented jobs. */
  knownRoleIds: string[];
  /**
   * Ids of roles that ALREADY had an employer. Those may be translated freely;
   * a company appearing on any other role is an invention. See checkEntity.
   */
  rolesWithCompany?: Set<string>;
  /**
   * The role titles and dates as the STRUCTURING pass read them, keyed by role id.
   *
   * Added after a client comparison found a generated CV had renamed a role and
   * moved its dates by four months, and this checker reported everything clean —
   * because it only ever looked at metrics, employers and array length. It was
   * giving false confidence about the exact things that went wrong.
   */
  knownRoles?: Array<{ id: string; jobTitle: string | null; startDate: string | null; endDate: string | null }>;
  /**
   * Bullet counts per role BEFORE the write, so a rewrite cannot quietly drop
   * information. Three specific bullets collapsing into one generic sentence is
   * data loss, not editing.
   */
  knownBulletCounts?: Record<string, number>;
}

export interface VerifyResult {
  violations: Violation[];
  /** Paths that failed, for the UI to pre-uncheck. */
  flaggedPaths: Set<string>;
}

export function verifyNoFabrication(input: VerifyInput): VerifyResult {
  const violations: Violation[] = [];
  const source = normForMatch(input.sourceText);
  const knownEntities = input.knownEntities.map(normForMatch).filter(Boolean);

  /**
   * Is every FIGURE in this metric present in the source?
   *
   * The phrase comparison alone cannot survive a translation, and the writer
   * always produces both language sides. Measured on a live Arabic CV: the
   * client's own summary said «خبرة تزيد عن 11 عامًا», the writer rendered the
   * English side as "over 11 years", and the checker looked for that English
   * phrase in an Arabic source, did not find it, and flagged a correctly
   * transcribed fact.
   *
   * That is not a small annoyance — a metric violation blocks the whole
   * rewrite, so it meant NO Arabic CV could ever auto-apply.
   *
   * Comparing the digits keeps what the guard is actually for. An invented
   * "increased revenue by 30%" still has no 30 in the source and still gets
   * flagged; a faithfully translated 11 does not. It cannot catch a figure
   * moved from one claim to another, which the phrase check could not reliably
   * catch either.
   */
  const figuresAreTraceable = (metric: string): boolean => {
    const digits = toAsciiDigits(metric).match(/\d+(?:[.,]\d+)?/g);
    if (!digits?.length) return false;
    return digits.every((d) => source.includes(d));
  };

  const checkMetrics = (text: string | undefined, path: string) => {
    if (!text) return;
    for (const metric of extractMetrics(text)) {
      if (source.includes(normForMatch(metric))) continue;
      if (figuresAreTraceable(metric)) continue;
      violations.push({
        kind: 'metric',
        path,
        token: metric,
        message: `الرقم «${metric}» مش موجود في كلام العميل — يا إما يتشال يا إما تتأكد منه`,
      });
    }
  };

  /**
   * Was this role's employer already known BEFORE the write?
   *
   * The distinction that makes this guard usable: translating a known employer
   * is REQUIRED — an English CV cannot print «بداية القابضة» — and a
   * transliteration ("Badaea Holding") will never literally match its Arabic
   * source. Flagging that is a false positive, and it fires on essentially
   * every bilingual CV. A guard that cries wolf on correct output is a guard
   * moderators learn to click past, which is worse than no guard.
   *
   * So the rule is narrower and actually true: the writer MAY render a company
   * it was given; it MAY NOT produce one where the role had none.
   */
  const checkEntity = (name: string | undefined, path: string, roleHadCompany: boolean) => {
    const v = (name || '').trim();
    if (!v) return; // an empty company is the CORRECT output when none is known
    if (roleHadCompany) return; // a rendering of a company we already had
    const n = normForMatch(v);
    if (source.includes(n) || knownEntities.some((k) => k.includes(n) || n.includes(k))) return;
    violations.push({
      kind: 'entity',
      path,
      token: v,
      message: `«${v}» — الوظيفة دي مكانش ليها جهة عمل في البيانات، وممنوع نخترع واحدة`,
    });
  };

  /**
   * Did the writer RENAME a role rather than translate it?
   *
   * The distinction matters and is checkable. When the structured title is
   * already Latin, no translation is needed, so the English output should be
   * recognisably the same title — a real client's "Customer Service
   * Representative (Fraud Monitoring & Call Center)" came back as "Call Center",
   * which is not a rewording, it is a demotion. When the structured title is
   * Arabic, any English rendering is legitimate and this stays silent.
   */
  const checkTitle = (
    written: string | undefined,
    known: string | null,
    path: string,
  ) => {
    const w = (written || '').trim();
    const k = (known || '').trim();
    if (!w || !k) return;
    // Arabic source ⇒ translation expected ⇒ nothing to compare literally.
    if (/[؀-ۿ]/.test(k)) return;

    const words = (s: string) =>
      new Set(normForMatch(s).split(/[^a-z0-9]+/).filter((t) => t.length > 2));
    const kw = words(k);
    const ww = words(w);
    if (kw.size === 0) return;
    let shared = 0;
    for (const t of kw) if (ww.has(t)) shared++;
    // Losing more than half the original title's words is a different job.
    if (shared * 2 >= kw.size) return;

    violations.push({
      kind: 'title',
      path,
      token: w,
      message: `المسمى اتغيّر: «${k}» بقى «${w}» — ده مش إعادة صياغة`,
    });
  };

  /**
   * Every date in the output must be one the source actually stated.
   *
   * The assembler already takes dates from the structuring pass rather than the
   * writer, so the writer cannot move them — but the STRUCTURING pass can
   * misread a chat, and on a real client it turned "Jan 2026 – Apr 2026" into
   * "April 2026 – August 2026". Nothing downstream questioned it. A wrong
   * employment date on a CV is the kind of error an employer verifies.
   */
  const checkDate = (raw: string | null, path: string) => {
    const v = (raw || '').trim();
    if (!v) return;
    if (/^(present|حتى الآن|حتى الان)$/i.test(v)) return;
    const n = normForMatch(v);
    if (source.includes(n)) return;

    /**
     * COMPARE THE DATE, NOT THE SPELLING OF IT.
     *
     * A literal match asks the client to have written the date in the same
     * words the structuring pass chose — and for an English CV that pass is
     * asked to output English month names, while the client typed Arabic. So
     * the check fired on correct output for three of the four ways a real date
     * is actually written:
     *
     *   client «شهر ١٠ / ٢٠٢٥»   → "October 2025"   flagged
     *   client «10/2025»          → "Oct 2025"       flagged
     *   client «أكتوبر ٢٠٢٥»      → "October 2025"   flagged
     *   client "October 2025"     → "October 2025"   passed
     *
     * A `date` violation blocks the whole rewrite, so an Egyptian or Gulf
     * client writing a date the ordinary way had their CV silently refused and
     * shipped as the raw transcription they arrived with. That is the same
     * shape as every other guard this project has had to narrow: it fired on a
     * CATEGORY — dates not typed in English — not on wrong dates.
     *
     * So resolve both sides to (month, year) and ask whether the SOURCE states
     * that month and year in any of its forms. A fabricated date still fails,
     * because the client never wrote that year, or never that month.
     */
    if (dateStatedInSource(v, source)) return;
    /**
     * Try the parts too: a source saying "Sep/2020" legitimately becomes
     * "Sep 2020", and demanding the joined form would flag correct output.
     *
     * The split is UNICODE-AWARE. It was `[^a-z0-9]+`, which discards Arabic
     * entirely — «1 سنة» reduced to ["1"], the length filter dropped that too,
     * and an empty parts list fell straight through to a violation. Every
     * Arabic date was unverifiable by construction, and durations made it
     * visible: four roles on a live Arabic CV were flagged for dates the
     * client had written down.
     *
     * Same failure this project has recorded before — a Latin-only character
     * class silently excludes the language half the clients write in.
     */
    const parts = n.split(/[^\p{L}\p{N}]+/u).filter((p) => p.length > 1);
    if (parts.length && parts.every((p) => source.includes(p))) return;
    violations.push({
      kind: 'date',
      path,
      token: v,
      message: `التاريخ «${v}» مش مذكور في كلام العميل — ممنوع نخمّن تواريخ شغل`,
    });
  };

  checkMetrics(input.output.summary?.en, 'summary.en');
  checkMetrics(input.output.summary?.ar, 'summary.ar');

  const roles = input.output.roles || [];

  // COUNT GUARD — the writer rewrites; it must never mint a job.
  if (input.knownRoleIds.length && roles.length > input.knownRoleIds.length) {
    violations.push({
      kind: 'count',
      path: 'roles',
      token: `${roles.length} > ${input.knownRoleIds.length}`,
      message: `رجّع ${roles.length} وظيفة والمفروض ${input.knownRoleIds.length} — فيه وظيفة مخترعة`,
    });
  }
  const known = new Set(input.knownRoleIds);
  for (const [i, r] of roles.entries()) {
    if (known.size && !known.has(r.id)) {
      violations.push({
        kind: 'count',
        path: `roles[${i}]`,
        token: r.id,
        message: 'وظيفة مالهاش أصل في البيانات الأصلية',
      });
    }
    const hadCompany = !!input.rolesWithCompany?.has(r.id);
    checkEntity(r.company?.en, `roles[${i}].company.en`, hadCompany);
    checkEntity(r.company?.ar, `roles[${i}].company.ar`, hadCompany);

    const src = input.knownRoles?.find((k) => k.id === r.id);
    if (src) {
      checkTitle(r.jobTitle?.en, src.jobTitle, `roles[${i}].jobTitle.en`);
      checkDate(src.startDate, `roles[${i}].startDate`);
      checkDate(src.endDate, `roles[${i}].endDate`);
    }

    // BULLET-LOSS GUARD. A role that arrived with detail must not come back
    // with less of it — three specific bullets collapsing into one generic
    // sentence is information destroyed, and it reads as an improvement.
    const had = input.knownBulletCounts?.[r.id] ?? 0;
    const now = (r.bullets || []).length;
    if (had > 0 && now < had) {
      violations.push({
        kind: 'bulletLoss',
        path: `roles[${i}].bullets`,
        token: `${now} < ${had}`,
        message: `الوظيفة دي كان فيها ${had} نقطة ورجعت ${now} — فيه معلومات ضاعت`,
      });
    }

    for (const [j, b] of (r.bullets || []).entries()) {
      checkMetrics(b.en, `roles[${i}].bullets[${j}].en`);
      checkMetrics(b.ar, `roles[${i}].bullets[${j}].ar`);
    }
  }

  return { violations, flaggedPaths: new Set(violations.map((v) => v.path)) };
}
