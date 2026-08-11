/**
 * The 12 ATS scoring rules. Each is pure, deterministic, and runs in
 * sub-millisecond time on a typical Profile. Total weight = 100.
 *
 * Categories follow the 2026 industry standard (per Rezi's published
 * 23-checkpoint scoring) condensed to the dozen highest-signal checks
 * for the GCC market:
 *
 *   Content (40 pts):
 *     action-verbs · quantification · filler-language · bullet-length
 *
 *   Format (30 pts):
 *     section-structure · date-consistency · length · contact-completeness
 *
 *   Optimization (30 pts):
 *     skill-count · language-balance · gcc-fields · keyword-coverage
 *
 * Adding a new rule = add an AtsRule to the RULES array. The runner
 * picks it up automatically. Keep individual weights small (3-10) so
 * one missing field doesn't tank the total score.
 */

import type { AtsRule, Fix } from './types';
import type { Profile, Document } from '../schema';
import type { BlockType } from '../schema/block';
import { hasMetric, toAsciiDigits, QUANTIFIED_BULLETS_TARGET } from '../text/metrics';
import { inferTargetMarket } from '../mena/rules';

// ── Helpers ────────────────────────────────────────────────────────

/**
 * Which text side a rule should judge. An Arabic document must be scored on
 * the Arabic text the recruiter actually sees — not a stale English side.
 * 'bilingual' keeps the historical en-first preference (both sides render).
 */
function preferredLang(document: Document): 'ar' | 'en' {
  return document.language === 'ar' ? 'ar' : 'en';
}

/**
 * Read a BilingualText, preferring the document's language side when
 * non-empty and falling back to the other side.
 */
function anyText(bt: { ar?: string; en?: string } | undefined, prefer: 'ar' | 'en' = 'en'): string {
  if (!bt) return '';
  const primary = (bt[prefer] ?? '').trim();
  if (primary) return primary;
  return ((prefer === 'ar' ? bt.en : bt.ar) ?? '').trim();
}

/**
 * Flatten every responsibility bullet across all experience entries
 * into one array. Bilingual: we pick the document-language side when
 * filled, falling back to the other side.
 */
function allBullets(profile: Profile, prefer: 'ar' | 'en' = 'en'): string[] {
  const out: string[] = [];
  for (const e of profile.experiences) {
    for (const r of e.responsibilities || []) {
      const txt = anyText(r, prefer);
      if (txt) out.push(txt);
    }
  }
  return out;
}

/**
 * Below this many user-authored words the "vacuous truth" rules (filler
 * avoidance, GCC waiver, doc length) have nothing to evaluate and must score
 * 0 instead of handing out free full marks — a blank CV used to open at ~39/100
 * purely from penalty-only rules with no content to penalize.
 */
const MIN_EVALUABLE_WORDS = 30;

/** Rough count of the user-authored words the content rules can evaluate. */
function evaluableWordCount(profile: Profile, prefer: 'ar' | 'en'): number {
  const corpus = [
    anyText(profile.summary, prefer),
    ...allBullets(profile, prefer),
    ...profile.skills.map((s) => anyText(s.name, prefer)),
  ].join(' ');
  return wordCount(corpus);
}

/**
 * True when the profile has essentially no scoreable content (no experience,
 * no skills, no education, and fewer than MIN_EVALUABLE_WORDS in either
 * language). The scorer collapses the fix list to a single "add content"
 * suggestion in that state instead of six noisy per-rule fixes.
 */
export function isEssentiallyEmpty(profile: Profile): boolean {
  return (
    profile.experiences.length === 0 &&
    profile.skills.length === 0 &&
    profile.education.length === 0 &&
    evaluableWordCount(profile, 'en') < MIN_EVALUABLE_WORDS &&
    evaluableWordCount(profile, 'ar') < MIN_EVALUABLE_WORDS
  );
}

/** Total word count of a string (whitespace-split, no empties). */
function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

/** Build a Fix shaped helper. Inferred severity from points loss. */
function mkFix(args: Omit<Fix, 'severity'>): Fix {
  const severity: Fix['severity'] =
    args.points >= 7 ? 'high' : args.points >= 3 ? 'med' : 'low';
  return { ...args, severity };
}

// ── Word lists ─────────────────────────────────────────────────────

/**
 * Strong English action verbs (lowercase). Inclusive list; we look at
 * the first word of each bullet. Per Rezi/Resume.io recommendations.
 * Exported as THE canonical English verb lexicon — the Quality linter
 * (lint/bullet-quality.ts) consumes this same list so both panels agree.
 */
export const STRONG_VERBS_EN = new Set([
  'accelerated', 'achieved', 'administered', 'advised', 'analyzed',
  'architected', 'attained', 'audited', 'authored', 'automated', 'boosted',
  'budgeted', 'built', 'championed', 'coached', 'collaborated', 'conceived',
  'conducted', 'consolidated', 'converted', 'coordinated', 'crafted',
  'created', 'curated', 'cut', 'debugged', 'defined', 'delivered', 'deployed',
  'designed', 'developed', 'devised', 'diagnosed', 'directed', 'doubled',
  'drafted', 'drove', 'earned', 'eliminated', 'enabled', 'engineered',
  'enhanced', 'established', 'exceeded', 'executed', 'expanded', 'forecasted',
  'formulated', 'founded', 'generated', 'grew', 'guided', 'headed',
  'identified', 'implemented', 'improved', 'increased', 'influenced',
  'initiated', 'instituted', 'integrated', 'introduced', 'invented',
  'investigated', 'launched', 'led', 'managed', 'maximized', 'mentored',
  'migrated', 'minimized', 'modernized', 'monitored', 'negotiated',
  'optimized', 'orchestrated', 'organized', 'outperformed', 'overhauled',
  'oversaw', 'partnered', 'pioneered', 'planned', 'presented', 'prioritized',
  'procured', 'produced', 'programmed', 'published', 'rebuilt', 'recruited',
  'redesigned', 'reduced', 'reengineered', 'refactored', 'researched',
  'resolved', 'restructured', 'revamped', 'revitalized', 'saved', 'scaled',
  'secured', 'shipped', 'simplified', 'slashed', 'solved', 'spearheaded',
  'standardized', 'streamlined', 'strengthened', 'supervised', 'surpassed',
  'sustained', 'taught', 'tested', 'trained', 'transformed', 'tripled',
  'unified', 'upgraded', 'validated', 'won',
]);

/**
 * Normalize one Arabic token for verb matching:
 *   - strip diacritics/tashkeel (U+064B–U+0652, superscript alef U+0670)
 *     and tatweel (U+0640) so "طوّرت" and "طورت" compare equal
 *   - unify alef variants (أ إ آ → ا) so hamza spelling doesn't matter
 *
 * Deliberately does NOT strip a leading و/ف: that used to corrupt the verb
 * list itself (وفّرت→"فرت", فاوضت→"اوضت") and made "فقدت"→"قدت" a false
 * strong verb. Conjunction handling now happens at MATCH time only, and only
 * for و (see ruleActionVerbs) — ف as a conjunction at bullet start is rare
 * while ف as a root letter (فاوضت، فحصت) is common.
 * Exported so the Quality linter tallies opening tokens the same way.
 */
export function normalizeArabicToken(token: string): string {
  return token
    // tashkeel + superscript alef + tatweel
    .replace(/[ً-ْٰـ]/g, '')
    .replace(/[أإآ]/g, 'ا'); // alef variants → bare alef
}

/**
 * A short display list of first-person Arabic verbs for hint copy — every
 * entry MUST earn credit in STRONG_VERBS_AR below, so following one panel's
 * advice always satisfies the other. The Quality linter's hints read this.
 */
export const STRONG_VERB_HINTS_AR: readonly string[] = [
  'قدت', 'طوّرت', 'بنيت', 'حسّنت', 'أدرت', 'نفّذت', 'أطلقت',
];

/**
 * Arabic verbs commonly used at the start of CV bullets (first-person past,
 * how CV bullets are written). We match by "starts with" because Arabic
 * verbs take suffixes; root-level matching would need a stemmer (out of
 * scope). Stored ONCE in normalized form (diacritics/hamza only — no
 * conjunction stripping) and deduped after normalizing.
 * Exported as THE canonical Arabic verb lexicon (see STRONG_VERBS_EN note).
 */
export const STRONG_VERBS_AR: string[] = Array.from(
  new Set(
    [
      'قدت', 'قمت', 'طوّرت', 'بنيت', 'صمّمت', 'أطلقت', 'أنشأت', 'أدرت',
      'حقّقت', 'حسّنت', 'زدت', 'خفّضت', 'وفّرت', 'نفّذت', 'قدّمت', 'كتبت',
      'حلّلت', 'أعدت', 'دربت', 'أشرفت', 'تعاونت', 'بادرت', 'هندست', 'برمجت',
      // Expansion 2026-07 — measurable/leadership verbs common in GCC CVs.
      'رفعت', 'ضاعفت', 'قلصت', 'عالجت', 'أتممت', 'نظمت', 'خططت', 'قيمت',
      'راجعت', 'طبقت', 'حولت', 'وسعت', 'عززت', 'جهزت', 'ابتكرت', 'صغت',
      'هيكلت', 'حدثت', 'رقمنت', 'أتمتت', 'اكتشفت', 'وظفت', 'استقطبت',
      'فاوضت', 'سرعت', 'ضبطت', 'وثقت', 'نشرت', 'أسست',
    ].map(normalizeArabicToken),
  ),
);

/**
 * Filler / weak phrases that ATS systems and recruiters flag as
 * non-substantive. Each occurrence costs points. Case-insensitive
 * substring match on lowercased bullet text.
 */
const FILLER_PHRASES = [
  'responsible for',
  'helped with',
  'worked on',
  'worked with',
  'duties included',
  'tasks included',
  'in charge of',
  'familiar with',
  'exposure to',
  'assisted with',
  'participated in',
  'took part in',
  'involved in',
  'was part of',
  'engaged in',
  'assisted in',
  'contributed to',
  'dealt with',
  // Arabic equivalents (overlapping phrases are safe — the matcher merges
  // overlapping spans, so "كنت مسؤولة عن…" hitting two entries counts once)
  'كنت مسؤول',
  'كنت مسؤولة',
  'مسؤول عن',
  'مسؤولة عن',
  'ساعدت في',
  'عملت على',
  'عملت في',
  'مهامي شملت',
  'شاركت في',
  'اشتركت في',
  'كنت جزء',
  'مكلف ب',
  'مكلفة ب',
  'من واجباتي',
  'كان من ضمن مهامي',
];

/** True when the bullet carries at least one real metric signal. Delegates to
 *  the single shared detector (../text/metrics) so the ATS score and the
 *  Quality panel can never disagree on what "has a metric" means. */
function isQuantified(s: string): boolean {
  return hasMetric(s);
}

// ── Rules ─────────────────────────────────────────────────────────

/**
 * 1. ACTION VERBS (10 pts) — % of bullets that start with a strong
 *    verb. ≥ 80% = full marks. Linear scale below.
 */
const ruleActionVerbs: AtsRule = {
  id: 'action-verbs',
  weight: 10,
  category: 'content',
  nameAr: 'الأفعال القوية',
  nameEn: 'Action Verbs',
  evaluate(profile, document) {
    const bullets = allBullets(profile, preferredLang(document));
    if (bullets.length === 0) {
      return {
        score: 0,
        fix: mkFix({
          ruleId: 'action-verbs',
          points: 10,
          labelAr: 'أضف مسؤوليات لكل خبرة عمل (تبدأ بفعل قوي)',
          labelEn: 'Add responsibility bullets to each experience entry',
          target: { section: 'experience' },
        }),
      };
    }
    let strong = 0;
    for (const b of bullets) {
      // Strip a leading non-letter (RLM/bullet glyph/quote that Word/PDF paste
      // prepends) so Arabic verb detection isn't broken while English is immune.
      const norm = b.replace(/^[^\p{L}]+/u, '');
      const firstWord = norm.split(/\s+/)[0].toLowerCase().replace(/[^a-zA-Z؀-ۿ]/g, '');
      const isEnStrong = STRONG_VERBS_EN.has(firstWord);
      // Normalize the first token the same way the verb list was normalized
      // (diacritics + hamza), then try it as-is AND with ONE leading و
      // conjunction stripped — so "وطوّرت" matches "طورت" while و-initial
      // verbs like "وفّرت" still match themselves. ف is never stripped:
      // "فقدت ثقة العميل" must NOT earn credit as "قدت".
      const arToken = normalizeArabicToken(firstWord);
      const arCandidates = [arToken];
      if (/^و\p{L}/u.test(arToken)) arCandidates.push(arToken.slice(1));
      const isArStrong = arCandidates.some((t) =>
        STRONG_VERBS_AR.some((v) => t.startsWith(v)),
      );
      if (isEnStrong || isArStrong) strong++;
    }
    const pct = strong / bullets.length;
    const score = Math.min(10, (pct / 0.8) * 10);
    if (score >= 10) return { score: 10 };
    const missing = Math.max(1, Math.ceil(bullets.length * 0.8) - strong);
    return {
      score,
      fix: mkFix({
        ruleId: 'action-verbs',
        // Never show a "+0" badge next to a "rewrite N bullets" instruction —
        // if there's a fix to suggest, it's worth at least 1 point.
        points: Math.max(1, Math.round(10 - score)),
        labelAr: `استبدل ${missing} نقطة بفعل قوي ("قدت"، "طوّرت"، "حسّنت"…)`,
        labelEn: `Rewrite ${missing} bullets to start with a strong verb (led, built, optimized…)`,
        target: { section: 'experience' },
      }),
    };
  },
};

/**
 * 2. QUANTIFICATION (10 pts) — % of bullets containing a number,
 *    percentage, currency, or "+N" pattern. Full marks at the shared
 *    QUANTIFIED_BULLETS_TARGET (60%) — the same target the Quality
 *    panel warns against, so the two can't contradict each other.
 *    Gentler than action-verbs because not every bullet has a metric
 *    (some describe collaboration, leadership, qualitative impact).
 */
const ruleQuantification: AtsRule = {
  id: 'quantification',
  weight: 10,
  category: 'content',
  nameAr: 'استخدام الأرقام',
  nameEn: 'Quantification',
  evaluate(profile, document) {
    const bullets = allBullets(profile, preferredLang(document));
    if (bullets.length === 0) return { score: 0 };
    const quantified = bullets.filter((b) => isQuantified(b)).length;
    const pct = quantified / bullets.length;
    const score = Math.min(10, (pct / QUANTIFIED_BULLETS_TARGET) * 10);
    if (score >= 10) return { score: 10 };
    const need = Math.max(1, Math.ceil(bullets.length * QUANTIFIED_BULLETS_TARGET) - quantified);
    return {
      score,
      fix: mkFix({
        ruleId: 'quantification',
        points: Math.max(1, Math.round(10 - score)),
        labelAr: `أضف رقماً أو نسبة لـ ${need} نقطة (مثلاً "زاد المبيعات بـ ٣٠٪")`,
        labelEn: `Add a number or % to ${need} bullets (e.g. "increased sales by 30%")`,
        target: { section: 'experience' },
      }),
    };
  },
};

/**
 * 3. FILLER LANGUAGE (10 pts) — penalty-only. Each occurrence of a
 *    weak phrase ("responsible for", "helped with") costs 2 pts.
 *    Floor at 0. With 5+ occurrences the rule maxes out the penalty.
 */
const ruleFillerLanguage: AtsRule = {
  id: 'filler-language',
  weight: 10,
  category: 'content',
  nameAr: 'تجنّب العبارات الضعيفة',
  nameEn: 'Avoid Filler Language',
  evaluate(profile, document) {
    // A blank CV has no text to be penalized — full marks here would be a
    // vacuous truth inflating empty docs, so below the minimal-content
    // threshold the rule scores 0 with no fix (adding content comes first).
    if (evaluableWordCount(profile, preferredLang(document)) < MIN_EVALUABLE_WORDS) {
      return { score: 0 };
    }
    // Count filler within ONE text side, merging overlapping matches so a single
    // span ("كنت مسؤول عن…" matched by both 'كنت مسؤول' AND 'مسؤول عن') is one
    // weakness, not two.
    const fillerSpans = (text: string | undefined): number => {
      if (!text) return 0;
      const low = text.toLowerCase();
      const spans: Array<[number, number]> = [];
      for (const f of FILLER_PHRASES) {
        const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Boundary-aware: raw substring matching hit "worked with" inside
        // "Networked with…" and "عملت في" inside "استعملت في…". English
        // phrases get \b on both ends; Arabic ones get a Unicode letter
        // guard on the START only (JS \b is ASCII-blind) — no trailing
        // guard because entries like 'مكلف ب' intentionally attach to the
        // next word ("مكلف بإدارة").
        const re = /[؀-ۿ]/.test(f)
          ? new RegExp(`(?<!\\p{L})${escaped}`, 'gu')
          : new RegExp(`\\b${escaped}\\b`, 'g');
        let m: RegExpExecArray | null;
        while ((m = re.exec(low)) !== null) {
          spans.push([m.index, m.index + m[0].length]);
          if (m.index === re.lastIndex) re.lastIndex++; // guard zero-length
        }
      }
      if (!spans.length) return 0;
      spans.sort((a, b) => a[0] - b[0]);
      let count = 0;
      let curEnd = -1;
      for (const [s, e] of spans) {
        if (s >= curEnd) { count++; curEnd = e; } // new, non-overlapping span
        else curEnd = Math.max(curEnd, e);        // overlaps prior → same weakness
      }
      return count;
    };
    // Per bullet/summary take the MAX filler across the ar/en sides — they're
    // translations of the same content, so a concept phrased as filler in BOTH
    // languages is one weakness, not two (no bilingual double-penalty). Summing
    // across distinct items still accumulates genuinely separate filler. We still
    // scan both sides (not just en) so Arabic filler on an auto-translated CV is
    // caught even when the English side is clean.
    const items: Array<{ ar?: string; en?: string } | undefined> = [
      ...profile.experiences.flatMap((e) => e.responsibilities ?? []),
      profile.summary,
    ];
    let hits = 0;
    for (const bt of items) {
      if (!bt) continue;
      hits += Math.max(fillerSpans(bt.ar), fillerSpans(bt.en));
    }
    const score = Math.max(0, 10 - hits * 2);
    if (score === 10) return { score: 10 };
    return {
      score,
      fix: mkFix({
        ruleId: 'filler-language',
        points: 10 - score,
        labelAr: `استبدل ${hits} عبارة ضعيفة (مثل "مسؤول عن"، "ساعدت في") بفعل مباشر`,
        labelEn: `Replace ${hits} filler phrases (e.g. "responsible for") with direct action verbs`,
        target: { section: 'experience' },
      }),
    };
  },
};

/**
 * 4. BULLET LENGTH (10 pts) — % of bullets in the sweet spot. The band is
 *    language-aware: English 8-25 words; Arabic 6-20 (clitics pack into
 *    single tokens, so a strong 6-word Arabic bullet equals a ~9-word
 *    English one). Keyed per bullet to the side actually being scored.
 *    ≥ 70% in band = full marks.
 */
const ruleBulletLength: AtsRule = {
  id: 'bullet-length',
  weight: 10,
  category: 'content',
  nameAr: 'طول النقاط',
  nameEn: 'Bullet Length',
  evaluate(profile, document) {
    const bullets = allBullets(profile, preferredLang(document));
    if (bullets.length === 0) return { score: 0 };
    const bandOf = (b: string) =>
      /[؀-ۿ]/.test(b) ? { min: 6, max: 20 } : { min: 8, max: 25 };
    const inBand = bullets.filter((b) => {
      const wc = wordCount(b);
      const { min, max } = bandOf(b);
      return wc >= min && wc <= max;
    }).length;
    const pct = inBand / bullets.length;
    const score = Math.min(10, (pct / 0.7) * 10);
    // Full marks only at the documented ≥70% in-band — not the ~63% that a
    // `score >= 9` shortcut used to round up to a perfect 10.
    if (pct >= 0.7) return { score: 10 };
    const tooShort = bullets.filter((b) => wordCount(b) < bandOf(b).min).length;
    const tooLong = bullets.filter((b) => wordCount(b) > bandOf(b).max).length;
    // Quote the band of the majority script so the advice matches the text.
    const arMajority = bullets.filter((b) => /[؀-ۿ]/.test(b)).length * 2 > bullets.length;
    const bandAr = arMajority ? '٦-٢٠' : '٨-٢٥';
    const bandEn = arMajority ? '6-20' : '8-25';
    const issue =
      tooLong > tooShort
        ? { labelAr: `قصّر ${tooLong} نقطة طويلة (الأمثل ${bandAr} كلمة)`, labelEn: `Shorten ${tooLong} long bullets (aim for ${bandEn} words)` }
        : { labelAr: `وسّع ${tooShort} نقطة قصيرة (الأمثل ${bandAr} كلمة)`, labelEn: `Expand ${tooShort} short bullets (aim for ${bandEn} words)` };
    return {
      score,
      fix: mkFix({
        ruleId: 'bullet-length',
        // Never a "+0" badge — a suggested rewrite is worth at least 1 point.
        points: Math.max(1, Math.round(10 - score)),
        ...issue,
        target: { section: 'experience' },
      }),
    };
  },
};

/**
 * 5. SECTION STRUCTURE (10 pts) — required sections present in the
 *    Document's block list. Missing a required block = -3 pts each.
 *    Required: header, summary, experience, education, skills.
 */
const ruleSectionStructure: AtsRule = {
  id: 'section-structure',
  weight: 10,
  category: 'format',
  nameAr: 'الأقسام الأساسية',
  nameEn: 'Section Structure',
  evaluate(profile, document) {
    const prefer = preferredLang(document);
    const required: BlockType[] = ['header', 'summary', 'experience', 'education', 'skills'];
    const have = new Set<BlockType>(
      document.blocks.filter((b) => b.visible).map((b) => b.type),
    );
    // A section counts only when it has CONTENT — every doc ships with the
    // block shells pre-arranged, so "the block exists" alone gave a blank CV
    // full section marks. Empty shells are missing sections.
    const hasContent: Partial<Record<BlockType, boolean>> = {
      header: !!anyText(profile.fullName, prefer),
      summary: !!anyText(profile.summary, prefer),
      experience: profile.experiences.length > 0,
      education: profile.education.length > 0,
      skills: profile.skills.length > 0,
    };
    const missing = required.filter((t) => !have.has(t) || !hasContent[t]);
    const score = Math.max(0, 10 - missing.length * 3);
    if (missing.length === 0) {
      // Depth check: all sections present can still be hollow. An experience
      // entry with fewer than 2 real bullets reads thin to both ATS parsers
      // and recruiters. Only runs when nothing is missing — a missing-blocks
      // fix always wins (it's the bigger point loss).
      if (profile.experiences.length > 0) {
        const thin = profile.experiences.filter(
          (e) => (e.responsibilities || []).filter((r) => anyText(r)).length < 2,
        ).length;
        if (thin > 0) {
          return {
            score: 7,
            fix: mkFix({
              ruleId: 'section-structure',
              points: 3,
              labelAr: `أضف نقطتين على الأقل لكل خبرة عمل (${thin} خبرة ناقصة)`,
              labelEn: `Add at least 2 bullets to each experience (${thin} thin entries)`,
              target: { section: 'experience' },
            }),
          };
        }
      }
      return { score: 10 };
    }
    // Localize the section names — never interpolate raw English BlockType ids
    // into the Arabic label.
    const namesAr: Partial<Record<BlockType, string>> = {
      header: 'المعلومات الأساسية', summary: 'الملخص', experience: 'الخبرات', education: 'التعليم', skills: 'المهارات',
    };
    const namesEn: Partial<Record<BlockType, string>> = {
      header: 'Basic info', summary: 'Summary', experience: 'Experience', education: 'Education', skills: 'Skills',
    };
    return {
      score,
      fix: mkFix({
        ruleId: 'section-structure',
        points: 10 - score,
        labelAr: `أضف الأقسام الناقصة: ${missing.map((m) => namesAr[m] ?? m).join('، ')}`,
        labelEn: `Add missing sections: ${missing.map((m) => namesEn[m] ?? m).join(', ')}`,
        target: { section: 'overall' },
      }),
    };
  },
};

/**
 * 6. DATE CONSISTENCY (5 pts) — every experience + education entry
 *    has both startDate and endDate (or isCurrent=true). Missing
 *    endDate without isCurrent = -1 per entry.
 */
const ruleDateConsistency: AtsRule = {
  id: 'date-consistency',
  weight: 5,
  category: 'format',
  nameAr: 'تناسق التواريخ',
  nameEn: 'Date Consistency',
  evaluate(profile) {
    // No dated entries at all = nothing to be consistent about. Scoring 5/5
    // on a blank CV was a vacuous truth — score 0 (no fix: content first).
    if (profile.experiences.length === 0 && profile.education.length === 0) {
      return { score: 0 };
    }
    let issues = 0;
    for (const e of profile.experiences) {
      if (!e.startDate) issues++;
      else if (!e.endDate && !e.isCurrent) issues++;
    }
    for (const ed of profile.education) {
      // Education is often ongoing or lists only a graduation year, and the
      // schema has no isCurrent flag, so a missing endDate is NOT a real
      // inconsistency (it was falsely penalizing enrolled students). Only flag
      // an entry with no dates at all.
      if (!ed.startDate && !ed.endDate) issues++;
    }
    const score = Math.max(0, 5 - issues);
    if (issues === 0) return { score: 5 };
    return {
      score,
      fix: mkFix({
        ruleId: 'date-consistency',
        points: 5 - score,
        labelAr: `أكمل التواريخ في ${issues} عنصر (تاريخ البداية والنهاية، أو علّم "حتى الآن")`,
        labelEn: `Fill dates on ${issues} entries (start + end, or check "current")`,
        target: { section: 'experience' },
      }),
    };
  },
};

/**
 * 7. LENGTH (5 pts) — estimated total content fits in 1-2 A4 pages.
 *    Heuristic: total word count + section overhead.
 *      ≤ 250 words = too short (0.5 page) → -2
 *      251-650 = 1 page (sweet spot) → 5
 *      651-1100 = 1.5-2 pages → 5
 *      1101-1500 = 2-3 pages → -2
 *      > 1500 = > 3 pages → -3
 */
const ruleLength: AtsRule = {
  id: 'length',
  weight: 5,
  category: 'format',
  nameAr: 'طول المستند',
  nameEn: 'CV Length',
  evaluate(profile, document) {
    const prefer = preferredLang(document);
    // Count everything that actually renders — the fix text says "add
    // projects", so projects (and certs, volunteer, awards, courses,
    // languages, publications) must count toward clearing it.
    const corpus = [
      anyText(profile.summary, prefer),
      ...allBullets(profile, prefer),
      ...profile.skills.map((s) => anyText(s.name, prefer)),
      ...profile.education.map((e) =>
        [anyText(e.degree, prefer), anyText(e.fieldOfStudy, prefer), anyText(e.institution, prefer)].join(' '),
      ),
      ...profile.projects.map((p) => anyText(p.name, prefer) + ' ' + anyText(p.description, prefer)),
      ...profile.certifications.map((c) => anyText(c.name, prefer) + ' ' + anyText(c.issuer, prefer)),
      ...profile.volunteer.map((v) =>
        [anyText(v.role, prefer), anyText(v.organization, prefer), anyText(v.description, prefer)].join(' '),
      ),
      ...profile.awards.map((a) => anyText(a.name, prefer) + ' ' + anyText(a.description, prefer)),
      ...profile.courses.map((c) => anyText(c.name, prefer) + ' ' + anyText(c.provider, prefer)),
      ...profile.languages.map((l) => anyText(l.name, prefer)),
      ...profile.publications.map((p) => anyText(p.title, prefer) + ' ' + anyText(p.venue, prefer)),
    ].join(' ');
    const wc = wordCount(corpus);
    // Below the minimal-content threshold "too short" understates it — the
    // doc is effectively empty, and a near-zero word count earns 0, not 3.
    if (wc < MIN_EVALUABLE_WORDS) {
      return {
        score: 0,
        fix: mkFix({
          ruleId: 'length',
          points: 5,
          labelAr: 'سيرتك شبه فارغة — أضف الملخص والخبرات والمهارات أولاً',
          labelEn: 'Your CV is nearly empty — add a summary, experience and skills first',
          target: { section: 'overall' },
        }),
      };
    }
    if (wc >= 251 && wc <= 1100) return { score: 5 };
    if (wc <= 250) {
      return {
        score: 3,
        fix: mkFix({
          ruleId: 'length',
          points: 2,
          labelAr: 'سيرتك قصيرة جداً — وسّع الملخص أو أضف خبرات/مشاريع',
          labelEn: 'Your CV is too short — expand the summary or add experience/projects',
          target: { section: 'overall' },
        }),
      };
    }
    if (wc <= 1500) {
      return {
        score: 3,
        fix: mkFix({
          ruleId: 'length',
          points: 2,
          labelAr: 'سيرتك طويلة (~٢-٣ صفحات) — قصّر الملخص ودمج نقاط متكرّرة',
          labelEn: 'CV is long (~2-3 pages) — trim the summary and merge repetitive bullets',
          target: { section: 'overall' },
        }),
      };
    }
    return {
      score: 2,
      fix: mkFix({
        ruleId: 'length',
        points: 3,
        labelAr: 'سيرتك طويلة جداً (>٣ صفحات) — احذف خبرات قديمة، اختصر النقاط',
        labelEn: 'CV is too long (>3 pages) — drop older experience, trim bullets',
        target: { section: 'overall' },
      }),
    };
  },
};

/**
 * 8. CONTACT COMPLETENESS (10 pts) — email, phone, location, LinkedIn.
 *    2.5 pts each. Email and phone validated by basic shape; missing
 *    LinkedIn is the most common gap.
 */
const ruleContactCompleteness: AtsRule = {
  id: 'contact-completeness',
  weight: 10,
  category: 'format',
  nameAr: 'بيانات التواصل',
  nameEn: 'Contact Completeness',
  evaluate(profile) {
    const c = profile.contact;
    const have = {
      email: /\S+@\S+\.\S+/.test(c.email),
      // Accept Arabic-Indic/Persian digits — a phone typed as "٠٥٠ ١٢٣ ٤٥٦٧" is valid.
      phone: /[\d+٠-٩۰-۹]/.test(c.phone) && toAsciiDigits(c.phone).replace(/\D/g, '').length >= 7,
      location: !!anyText(c.location),
      // Must actually look like a LinkedIn profile — a bare 6+ char string
      // (e.g. "abcdef") no longer earns the LinkedIn credit.
      linkedin: !!c.linkedin && /linkedin\.com|linkedin\.\w|\/in\//i.test(c.linkedin),
    };
    const got = Object.values(have).filter(Boolean).length;
    const score = got * 2.5;
    if (score === 10) return { score: 10 };
    const missing = (Object.entries(have) as Array<[string, boolean]>)
      .filter(([, v]) => !v)
      .map(([k]) => k);
    const arNames: Record<string, string> = {
      email: 'البريد الإلكتروني',
      phone: 'رقم الهاتف',
      location: 'الموقع/المدينة',
      linkedin: 'حساب LinkedIn',
    };
    return {
      score,
      fix: mkFix({
        ruleId: 'contact-completeness',
        // Whole-number chip ("+3", never "+2.5") — the underlying score stays
        // fractional so the total doesn't drift.
        points: Math.max(1, Math.round(10 - score)),
        labelAr: `أضف: ${missing.map((m) => arNames[m]).join('، ')}`,
        labelEn: `Add: ${missing.join(', ')}`,
        target: { section: 'contact' },
      }),
    };
  },
};

/**
 * 9. SKILL COUNT (5 pts) — 6-20 skills is the sweet spot. Fewer
 *    looks thin; more becomes a wall the recruiter skims past.
 */
const ruleSkillCount: AtsRule = {
  id: 'skill-count',
  weight: 5,
  category: 'optimization',
  nameAr: 'عدد المهارات',
  nameEn: 'Skill Count',
  evaluate(profile) {
    const n = profile.skills.length;
    if (n >= 6 && n <= 20) return { score: 5 };
    if (n < 6) {
      // Zero skills earns zero — the old Math.max(1, …) floor gave a blank
      // skills section a free point.
      const score = n === 0 ? 0 : Math.max(1, n * 0.7);
      return {
        score,
        fix: mkFix({
          ruleId: 'skill-count',
          points: Math.round(5 - score),
          labelAr: `أضف ${6 - n} مهارات على الأقل (الأمثل ٦-٢٠)`,
          labelEn: `Add at least ${6 - n} more skills (aim 6-20)`,
          target: { section: 'skills' },
        }),
      };
    }
    return {
      score: 3,
      fix: mkFix({
        ruleId: 'skill-count',
        points: 2,
        labelAr: `قلّل عدد المهارات لـ ٢٠ كحد أقصى (عندك ${n})`,
        labelEn: `Trim to ≤ 20 skills (you have ${n})`,
        target: { section: 'skills' },
      }),
    };
  },
};

/**
 * 10. LANGUAGE BALANCE (5 pts) — for bilingual users, every text field
 *     should be filled in BOTH ar and en. The check looks at the user's
 *     primary content: fullName, jobTitle, summary, and first experience
 *     entry. If the document language is single-language ('ar' or 'en'),
 *     we only require that one filled — partial bilingual penalty waived.
 */
const ruleLanguageBalance: AtsRule = {
  id: 'language-balance',
  weight: 5,
  category: 'optimization',
  nameAr: 'اكتمال اللغتين',
  nameEn: 'Bilingual Completeness',
  evaluate(profile, document) {
    const isBilingual = document.language === 'bilingual';
    if (!isBilingual) {
      // Single-language doc: partial credit across the three key fields in
      // the active language (name, title, summary) — not all-or-nothing.
      const lang = document.language as 'ar' | 'en';
      const checks = [
        !!profile.fullName[lang]?.trim(),
        !!profile.jobTitle[lang]?.trim(),
        !!profile.summary[lang]?.trim(),
      ];
      const got = checks.filter(Boolean).length;
      const score = (got / checks.length) * 5;
      if (score >= 5) return { score: 5 };
      return {
        score,
        fix: mkFix({
          ruleId: 'language-balance',
          points: Math.round(5 - score),
          labelAr: 'أكمل الاسم والملخص باللغة المستخدمة في الـ CV',
          labelEn: 'Complete name + summary in the CV language',
          target: { section: 'header' },
        }),
      };
    }
    // Bilingual: both languages must be filled for key fields. Use .trim() (like
    // the single-language branch) so a whitespace-only side doesn't count as filled.
    const both = (bt: { ar?: string; en?: string }) => !!bt.ar?.trim() && !!bt.en?.trim();
    const checks = [
      both(profile.fullName),
      both(profile.jobTitle),
      both(profile.summary),
    ];
    const got = checks.filter(Boolean).length;
    const score = (got / checks.length) * 5;
    if (score === 5) return { score: 5 };
    return {
      score,
      fix: mkFix({
        ruleId: 'language-balance',
        points: Math.round(5 - score),
        labelAr: 'أكمل الترجمة لكل اللغتين (الاسم، المسمى، الملخص)',
        labelEn: 'Fill both languages for name, title, summary',
        target: { section: 'header' },
      }),
    };
  },
};

/**
 * 11. GCC FIELDS (10 pts) — photo + nationality + visa status are expected ONLY
 *     for a GULF-targeted CV. Egypt/Levant/Western/global markets treat a photo
 *     as neutral-to-harmful and never expect visa status, so penalizing them for
 *     missing Gulf fields was wrong (it dragged down every Egyptian/Levantine
 *     Arabic CV). Market is inferred from the profile (saudization category /
 *     nationality / location) with the saudi-formal preset as an explicit Gulf
 *     intent signal; anything else — including an unknown market — waives.
 *
 *     Photo: 4 pts. Nationality: 3 pts. Visa: 3 pts.
 */
const ruleGccFields: AtsRule = {
  id: 'gcc-fields',
  weight: 10,
  category: 'optimization',
  nameAr: 'بيانات الخليج (صورة + جنسية + إقامة)',
  nameEn: 'GCC Personal Info',
  evaluate(profile, document) {
    // Gulf intent: an inferred Gulf market OR the deliberately-picked Saudi
    // formal template. Everything else (egypt/levant/western/global/unknown)
    // waives — these fields aren't expected there, so full marks, not a penalty.
    const gulfIntent =
      inferTargetMarket(profile) === 'gulf' || document.preset === 'saudi-formal';
    if (!gulfIntent) {
      // Waiving is only fair once there is real content to have inferred a
      // market from — a blank CV has no market signal, so the 10-pt waiver
      // was free points. Below the minimal-content threshold: 0, no fix.
      if (evaluableWordCount(profile, preferredLang(document)) < MIN_EVALUABLE_WORDS) {
        return { score: 0 };
      }
      return { score: 10 }; // not applicable for this market
    }
    let score = 0;
    const missing: string[] = [];
    if (profile.photoUrl) score += 4;
    else missing.push('photo');
    if (anyText(profile.gcc.nationality)) score += 3;
    else missing.push('nationality');
    if (profile.gcc.visaStatus !== 'none') score += 3;
    else missing.push('visa');
    if (missing.length === 0) return { score: 10 };
    const arNames: Record<string, string> = {
      photo: 'الصورة الشخصية',
      nationality: 'الجنسية',
      visa: 'حالة الإقامة',
    };
    return {
      score,
      fix: mkFix({
        ruleId: 'gcc-fields',
        points: 10 - score,
        labelAr: `أضف للسوق الخليجي: ${missing.map((m) => arNames[m]).join('، ')}`,
        labelEn: `Add for GCC market: ${missing.join(', ')}`,
        target: { section: 'gcc' },
      }),
    };
  },
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Normalize Arabic orthography for keyword matching: strip tashkeel/tatweel,
 * unify hamza-alef forms (آأإ→ا), ta-marbuta→ha and alef-maqsura→ya — the
 * spelling variants recruiters and JD writers use interchangeably.
 */
function normalizeArabicForMatch(s: string): string {
  return s
    .replace(/[ً-ْٰـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

/**
 * Optional Arabic proclitic cluster allowed BEFORE a term token in the
 * corpus: definite article (ال), conjunction (و), preposition+article
 * (بال/كال/فال/وال/لل/ولل). Attached without a space in Arabic, which is why
 * a plain boundary match on "تحليل بيانات" never found "تحليل البيانات".
 */
const AR_PROCLITIC = '(?:وال|فال|بال|كال|ولل|لل|ال|و)?';

/**
 * Boundary-aware "does this JD term appear in the CV corpus?" test.
 *
 *  - Arabic: hamza/ta-marbuta-normalized on BOTH sides, each term token
 *    tolerates an attached proclitic in the corpus (ال، و، بال…), and a
 *    leading ال/و on the term itself is treated as optional (kept precise —
 *    no root stemming).
 *  - Latin: the FINAL token accepts an optional plural (s/es), so
 *    "dashboard" matches "dashboards" (and vice versa).
 *  - Everything sits on Unicode letter/number boundaries so "AI" still never
 *    matches inside "email". Multi-word phrases keep flexible whitespace.
 *
 * Exported: LivePreview re-tests JD chips live against the CV text with the
 * exact same matcher, so the chips and the score can never disagree.
 */
export function termPresent(term: string, corpus: string): boolean {
  const t = normalizeArabicForMatch(toAsciiDigits(term)).toLowerCase().trim();
  if (!t) return false;
  const corp = normalizeArabicForMatch(toAsciiDigits(corpus)).toLowerCase();
  const tokens = t.split(/\s+/);
  const parts = tokens.map((tok, i) => {
    if (/[؀-ۿ]/.test(tok)) {
      // Term-side: a leading ال (or و) is spelling, not meaning — strip it so
      // "التحليل" and "تحليل" are the same term. Only when enough remains.
      let core = tok;
      if (/^ال./.test(core) && core.length - 2 >= 3) core = core.slice(2);
      else if (/^و./.test(core) && core.length - 1 >= 3) core = core.slice(1);
      return AR_PROCLITIC + escapeRe(core);
    }
    if (i === tokens.length - 1 && /[a-z]$/.test(tok)) {
      // Latin final token: optional plural. If the term itself is plural,
      // drop the trailing s so the singular corpus form matches too.
      let base = tok;
      if (tok.length >= 4 && /[a-z]s$/.test(tok) && !/ss$/.test(tok)) base = tok.slice(0, -1);
      return escapeRe(base) + (base.length >= 3 ? '(?:es|s)?' : '');
    }
    return escapeRe(tok);
  });
  const pattern = parts.join('\\s+');
  try {
    return new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, 'u').test(corp);
  } catch {
    // Engines without lookbehind: substring fallback (pre-2020 Safari).
    return corp.includes(t);
  }
}

/**
 * 12. KEYWORD COVERAGE (10 pts) — two modes:
 *
 *     JD MODE (when the user ran the JD-match tool this session): score the
 *     REAL keyword coverage against the pasted job description. The JD term SET
 *     (matched ∪ missing) is frozen at analysis time, but presence is RE-TESTED
 *     LIVE against the current CV text — so the moment the user adds a missing
 *     keyword the score rises and the fix clears (a frozen matched/missing split
 *     would never move). This is the strongest ATS signal we have.
 *
 *     HEURISTIC MODE (no JD pasted): structural proxy —
 *       - has summary (3 pts)
 *       - skills > 0 (3 pts)
 *       - >= 1 certification or project (2 pts)
 *       - >= 1 language entry (2 pts)
 */
const ruleKeywordCoverage: AtsRule = {
  id: 'keyword-coverage',
  weight: 10,
  category: 'optimization',
  nameAr: 'تغطية الكلمات المفتاحية',
  nameEn: 'Keyword Coverage',
  evaluate(profile, _document, ctx) {
    const jd = ctx?.jd;
    // The full JD term set (dedup, trimmed). Presence is recomputed below, so
    // the matched/missing split from analysis time is used only as the term list.
    const terms = jd
      ? Array.from(
          new Set(
            [...(jd.matched ?? []), ...(jd.missing ?? [])]
              .map((t) => t.trim())
              .filter(Boolean),
          ),
        )
      : [];
    if (terms.length > 0) {
      // Live corpus of everything a keyword could legitimately appear in, both
      // languages. Education, languages, company names, courses and
      // publications are included — "Bachelor" or "Arabic" JD requirements
      // used to stay "missing" forever because those fields were skipped.
      const parts: Array<string | undefined> = [
        profile.summary?.en, profile.summary?.ar,
        profile.jobTitle?.en, profile.jobTitle?.ar,
      ];
      for (const e of profile.experiences) {
        parts.push(e.jobTitle?.en, e.jobTitle?.ar, e.company?.en, e.company?.ar);
        for (const r of e.responsibilities ?? []) parts.push(r.en, r.ar);
      }
      for (const s of profile.skills) parts.push(s.name?.en, s.name?.ar);
      for (const c of profile.certifications) parts.push(c.name?.en, c.name?.ar);
      for (const p of profile.projects) parts.push(p.name?.en, p.name?.ar, p.description?.en, p.description?.ar);
      for (const ed of profile.education) {
        parts.push(
          ed.degree?.en, ed.degree?.ar,
          ed.fieldOfStudy?.en, ed.fieldOfStudy?.ar,
          ed.institution?.en, ed.institution?.ar,
        );
      }
      for (const l of profile.languages) parts.push(l.name?.en, l.name?.ar);
      for (const co of profile.courses) parts.push(co.name?.en, co.name?.ar, co.provider?.en, co.provider?.ar);
      for (const pub of profile.publications) parts.push(pub.title?.en, pub.title?.ar, pub.venue?.en, pub.venue?.ar);
      const corpus = parts.filter(Boolean).join(' \n ');
      // Presence via the shared boundary-aware matcher (module-level
      // termPresent) — proclitic-tolerant Arabic, plural-tolerant Latin.
      const stillMissing = terms.filter((t) => !termPresent(t, corpus));
      const coverage = (terms.length - stillMissing.length) / terms.length;
      const score = Math.min(10, coverage * 10);
      if (stillMissing.length === 0) return { score: 10 };
      const top = stillMissing.slice(0, 3).join('، ');
      const topEn = stillMissing.slice(0, 3).join(', ');
      return {
        score,
        fix: mkFix({
          ruleId: 'keyword-coverage',
          points: Math.max(1, Math.round(10 - score)),
          labelAr: `غطِّ كلمات الوظيفة الناقصة: ${top}${stillMissing.length > 3 ? '…' : ''}`,
          labelEn: `Cover the JD's missing keywords: ${topEn}${stillMissing.length > 3 ? '…' : ''}`,
          target: { section: 'skills' },
        }),
      };
    }
    let score = 0;
    const missing: string[] = [];
    if (anyText(profile.summary)) score += 3;
    else missing.push('summary');
    if (profile.skills.length > 0) score += 3;
    else missing.push('skills');
    if (profile.certifications.length + profile.projects.length > 0) score += 2;
    else missing.push('cert/proj');
    if (profile.languages.length > 0) score += 2;
    else missing.push('languages');
    if (missing.length === 0) return { score: 10 };
    const arNames: Record<string, string> = {
      summary: 'ملخص مهني',
      skills: 'قائمة مهارات',
      'cert/proj': 'شهادة أو مشروع',
      languages: 'لغة واحدة على الأقل',
    };
    return {
      score,
      fix: mkFix({
        ruleId: 'keyword-coverage',
        points: 10 - score,
        labelAr: `أضف: ${missing.map((m) => arNames[m]).join('، ')}`,
        labelEn: `Add: ${missing.join(', ')}`,
        target: { section: 'overall' },
      }),
    };
  },
};

/**
 * The full ordered list. Sum of weights MUST equal 100; add a unit
 * test in scorer.test.ts to keep this invariant.
 */
export const RULES: AtsRule[] = [
  ruleActionVerbs,
  ruleQuantification,
  ruleFillerLanguage,
  ruleBulletLength,
  ruleSectionStructure,
  ruleDateConsistency,
  ruleLength,
  ruleContactCompleteness,
  ruleSkillCount,
  ruleLanguageBalance,
  ruleGccFields,
  ruleKeywordCoverage,
];
