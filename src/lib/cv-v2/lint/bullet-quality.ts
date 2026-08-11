/**
 * Bullet-quality linter — deterministic, AI-free.
 *
 * Runs on every editor render via useMemo to power QualityCheckPanel. Three
 * checks, all derived from the standards in CV_Reference_Guide:
 *
 *   1. BANNED phrases  — "Responsible for", "Assisted with", etc. Reliable
 *      regex scan beats AI judgment, which sometimes lets these through.
 *   2. Verb diversity  — within one experience, the same opening verb
 *      should not appear more than twice. Recruiter eye-roll trigger.
 *   3. Quantification  — % of bullets containing a number / %, /$/, count,
 *      timeframe. Target = the shared QUANTIFIED_BULLETS_TARGET (also used
 *      by the ATS quantification rule).
 *
 * Returns the same MenaWarning-shaped object used by mena/rules.ts so the
 * Quality panel and the MENA panel render with the same component vocab.
 */

import type { Profile, ExperienceItem } from '../schema';
import type { MenaSeverity } from '../mena/rules';
import { hasMetric, QUANTIFIED_BULLETS_TARGET } from '../text/metrics';
import { STRONG_VERB_HINTS_AR, normalizeArabicToken } from '../ats-score/rules';

// ============================================
// Types
// ============================================

export interface QualityWarning {
  id: string;
  severity: MenaSeverity;
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  fixHintEn?: string;
  fixHintAr?: string;
  /** Optional pointer back to the originating bullet for future deep-link. */
  experienceId?: string;
  bulletIndex?: number;
}

export interface QualityReport {
  warnings: QualityWarning[];
  /** Aggregated stats the panel shows in a stat banner. */
  stats: {
    totalBullets: number;
    quantifiedBullets: number;
    quantificationPct: number;
    bannedHits: number;
    verbRepeatCases: number;
  };
}

// ============================================
// Constants
// ============================================

/**
 * The banned-phrase lists. Stored as lowercase regex source. Word-boundaries
 * are important so we don't false-positive "helped with" inside a longer
 * legitimate clause that just happens to share letters.
 */
const BANNED_EN: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bresponsible for\b/i, label: 'Responsible for' },
  { pattern: /\bassisted with\b/i, label: 'Assisted with' },
  { pattern: /\bhelped with\b/i, label: 'Helped with' },
  { pattern: /\bworked on\b/i, label: 'Worked on' },
  { pattern: /\btasks included\b/i, label: 'Tasks included' },
  { pattern: /\bduties involved\b/i, label: 'Duties involved' },
  { pattern: /\bin charge of\b/i, label: 'In charge of' },
  { pattern: /\btook part in\b/i, label: 'Took part in' },
];

const BANNED_AR: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /مسؤول(?:ة)?\s+عن/, label: 'مسؤول عن' },
  { pattern: /ساعدت\s+في/, label: 'ساعدت في' },
  { pattern: /ساهمت\s+في/, label: 'ساهمت في' },
  { pattern: /عملت\s+على/, label: 'عملت على' },
  { pattern: /كان\s+من\s+ضمن\s+مهامي/, label: 'كان من ضمن مهامي' },
  { pattern: /من\s+واجباتي/, label: 'من واجباتي' },
];

/**
 * The Arabic verb hint shown wherever the linter recommends "start with a
 * strong verb". Sourced from the SHARED lexicon in ats-score/rules.ts —
 * first-person forms (قدت، طوّرت) that the ATS action-verbs rule actually
 * credits. The old hints here recommended 3rd-person forms (قاد، بنى) that
 * earned ZERO credit in the ATS score.
 */
const AR_VERB_HINT = STRONG_VERB_HINTS_AR.join('، ');

/**
 * Function words that legitimately open many bullets — never flagged as a
 * "repeated opening verb". Everything ELSE is tallied (any leading token,
 * not a curated verb list), so "Maintained…/Maintained…/Maintained…" and
 * Arabic repetition are caught too. Arabic entries in normalized form
 * (see normalizeArabicToken).
 */
const REPEAT_STOPLIST = new Set([
  // EN
  'the', 'a', 'an', 'and', 'i', 'in', 'on', 'at', 'of', 'for', 'with', 'to',
  'as', 'was', 'were', 'my', 'we', 'our', 'this', 'that',
  // AR — prepositions/particles
  'في', 'من', 'علي', 'على', 'الي', 'الى', 'عن', 'مع', 'ثم', 'كما', 'هذا', 'هذه', 'خلال',
]);

// ============================================
// Scanners (private)
// ============================================

function scanBullet(
  bullet: { en?: string; ar?: string },
  experienceId: string,
  index: number,
): QualityWarning[] {
  const en = bullet.en ?? '';
  const ar = bullet.ar ?? '';
  const enOut: QualityWarning[] = [];
  const arOut: QualityWarning[] = [];

  for (const { pattern, label } of BANNED_EN) {
    if (pattern.test(en)) {
      enOut.push({
        id: `banned-en-${experienceId}-${index}-${label.toLowerCase().replace(/\s+/g, '-')}`,
        severity: 'important',
        titleEn: `Bullet uses banned phrase: "${label}"`,
        titleAr: `النقطة فيها عبارة ممنوعة: "${label}"`,
        bodyEn: `"${label}" is the #1 weak-CV signal recruiters scan for. ATS scoring also penalizes it.`,
        bodyAr: `"${label}" أول إشارة ضعف الـ recruiter بيدور عليها — والـ ATS كمان بيحطمها في الترتيب.`,
        fixHintEn: 'Replace with an action verb: Led, Built, Delivered, Spearheaded, Reduced.',
        fixHintAr: `استبدلها بفعل قوي: ${AR_VERB_HINT}.`,
        experienceId,
        bulletIndex: index,
      });
    }
  }
  for (const { pattern, label } of BANNED_AR) {
    if (pattern.test(ar)) {
      arOut.push({
        id: `banned-ar-${experienceId}-${index}-${label.replace(/\s+/g, '-')}`,
        severity: 'important',
        titleEn: `Bullet uses banned Arabic phrase: "${label}"`,
        titleAr: `النقطة فيها عبارة عربية ممنوعة: "${label}"`,
        bodyEn: 'Weak verb construct — Arabic CV reviewers treat this the same way English ones treat "Responsible for".',
        bodyAr: 'تركيب فعلي ضعيف — مراجعي السيرة العربية بيقروه زي ما الإنجليزي بيقرا "Responsible for".',
        fixHintEn: `Lead with a strong verb: ${AR_VERB_HINT}.`,
        fixHintAr: `ابدأ بفعل قوي: ${AR_VERB_HINT}.`,
        experienceId,
        bulletIndex: index,
      });
    }
  }
  // The ar/en sides are translations of the same content — a phrase banned in
  // BOTH sides is ONE weakness, not two (mirrors the ATS filler rule's
  // max(ar, en) approach). Keep the side with more distinct hits.
  return enOut.length >= arOut.length ? enOut : arOut;
}

function isQuantified(bullet: { en?: string; ar?: string }): boolean {
  // Single shared detector (../text/metrics) — normalizes Arabic-Indic digits
  // and applies the canonical pattern set, so this can never disagree with the
  // ATS scorer on the same bullet.
  return hasMetric((bullet.en ?? '') + ' ' + (bullet.ar ?? ''));
}

function firstWord(s: string): string {
  if (!s) return '';
  const trimmed = s.trim();
  // Split on whitespace OR Arabic word boundary characters.
  const m = trimmed.match(/^[\p{L}\p{M}]+/u);
  return m ? m[0].toLowerCase() : '';
}

/**
 * For one experience, find opening tokens that lead 3+ bullets — in EITHER
 * language (the old scan only read the EN side, leaving the Arabic entries
 * of its dictionary dead code). Any leading token is tallied (minus a small
 * stoplist of function words) so uncommon repeats like "Maintained…" ×3 are
 * caught without a curated verb list. Emit at most one warning per
 * (experience, language, token).
 */
function scanVerbRepetition(exp: ExperienceItem): QualityWarning[] {
  if (!exp.responsibilities || exp.responsibilities.length < 3) return [];
  const out: QualityWarning[] = [];
  for (const lang of ['en', 'ar'] as const) {
    const tally = new Map<string, number>();
    for (const r of exp.responsibilities) {
      let v = firstWord(r[lang] ?? '');
      if (!v) continue;
      if (lang === 'ar') {
        // Normalize shadda/hamza + strip a leading و conjunction so
        // "وطوّرت" and "طورت" tally as the same opener.
        v = normalizeArabicToken(v);
        if (/^و\p{L}\p{L}/u.test(v)) v = v.slice(1);
      }
      if (REPEAT_STOPLIST.has(v)) continue;
      tally.set(v, (tally.get(v) ?? 0) + 1);
    }
    for (const [verb, n] of tally) {
      if (n <= 2) continue;
      const role = exp.jobTitle?.en || exp.jobTitle?.ar || 'this role';
      out.push({
        id: `verb-repeat-${exp.id}-${lang}-${verb}`,
        severity: 'info',
        titleEn: `"${verb}" starts ${n} bullets at "${role}"`,
        titleAr: `"${verb}" بيبدأ ${n} نقاط في "${role}"`,
        bodyEn: 'Repeating the same opening verb makes a CV monotonous and signals limited vocabulary. Diversify across each role.',
        bodyAr: 'تكرار نفس فعل البداية بيخلي السيرة رتيبة وبيوحي بفقر في الـ vocabulary. نوّع داخل كل وظيفة.',
        fixHintEn: 'Swap some bullets to other verbs: Led / Spearheaded / Delivered / Owned / Scaled / Reduced / Streamlined.',
        fixHintAr: `بدّل بعض النقاط لأفعال تانية: ${AR_VERB_HINT}.`,
        experienceId: exp.id,
      });
    }
  }
  return out;
}

// ============================================
// Public entry point
// ============================================

export function analyzeBulletQuality(profile: Profile): QualityReport {
  const warnings: QualityWarning[] = [];
  let totalBullets = 0;
  let quantifiedBullets = 0;
  let bannedHits = 0;
  let verbRepeatCases = 0;

  for (const exp of profile.experiences ?? []) {
    const respList = exp.responsibilities ?? [];
    respList.forEach((bullet, i) => {
      totalBullets += 1;
      if (isQuantified(bullet)) quantifiedBullets += 1;
      const bulletWarnings = scanBullet(bullet, exp.id, i);
      if (bulletWarnings.length > 0) bannedHits += bulletWarnings.length;
      warnings.push(...bulletWarnings);
    });
    const verbWarnings = scanVerbRepetition(exp);
    verbRepeatCases += verbWarnings.length;
    warnings.push(...verbWarnings);
  }

  // One aggregate warning for quantification when below the SHARED target
  // (the same QUANTIFIED_BULLETS_TARGET the ATS quantification rule scores
  // against, so the two panels can't contradict each other). Emitted ONCE
  // rather than per-bullet so the panel doesn't spam.
  const targetPct = Math.round(QUANTIFIED_BULLETS_TARGET * 100);
  if (totalBullets >= 3) {
    const pct = Math.round((quantifiedBullets / totalBullets) * 100);
    if (pct < targetPct) {
      const severity: MenaSeverity = pct < 30 ? 'important' : 'info';
      warnings.push({
        id: 'quantification-rate',
        severity,
        titleEn: `Only ${pct}% of bullets carry a metric (${quantifiedBullets}/${totalBullets})`,
        titleAr: `${pct}% فقط من النقاط فيها رقم (${quantifiedBullets}/${totalBullets})`,
        bodyEn: `The CV-quality target is ${targetPct}%+ bullets with a measurable result (%, $, count, timeframe). Unmetered bullets read as filler.`,
        bodyAr: `الهدف ${targetPct}%+ من النقاط فيها نتيجة قابلة للقياس (%, $, عدد, مدة زمنية). النقاط بدون أرقام بتتقرا "حشو".`,
        fixHintEn: 'For each unmetered bullet, ask: How many? How much? By when? — then bake the answer in.',
        fixHintAr: 'لكل نقطة بدون رقم اسأل: كام؟ بنسبة قد إيه؟ في قد إيه وقت؟ — وحط الإجابة فيها.',
      });
    }
  }

  // Sort: important first, info second.
  const order: Record<MenaSeverity, number> = { critical: 0, important: 1, info: 2 };
  warnings.sort((a, b) => order[a.severity] - order[b.severity]);

  return {
    warnings,
    stats: {
      totalBullets,
      quantifiedBullets,
      quantificationPct: totalBullets > 0 ? Math.round((quantifiedBullets / totalBullets) * 100) : 0,
      bannedHits,
      verbRepeatCases,
    },
  };
}
