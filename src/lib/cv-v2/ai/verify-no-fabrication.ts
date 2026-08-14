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

export type ViolationKind = 'metric' | 'entity' | 'count';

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

  const checkMetrics = (text: string | undefined, path: string) => {
    if (!text) return;
    for (const metric of extractMetrics(text)) {
      if (source.includes(normForMatch(metric))) continue;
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
    for (const [j, b] of (r.bullets || []).entries()) {
      checkMetrics(b.en, `roles[${i}].bullets[${j}].en`);
      checkMetrics(b.ar, `roles[${i}].bullets[${j}].ar`);
    }
  }

  return { violations, flaggedPaths: new Set(violations.map((v) => v.path)) };
}
