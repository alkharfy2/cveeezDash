/**
 * Shared types for the ATS scoring system.
 *
 * The scorer is deterministic (no LLM calls) — every rule is pure code
 * that reads a Profile + Document and returns a partial score + an
 * optional fix suggestion. Total = sum of all rule scores (capped at
 * each rule's weight). The whole pipeline runs in < 5ms client-side
 * so the editor can recompute on every keystroke.
 */

import type { Profile, Document } from '../schema';

/**
 * One actionable suggestion attached to a rule that's NOT at full
 * marks. The editor's AtsScorePanel ranks fixes by `points` (highest
 * gain first) and shows them as a clickable list.
 */
export interface Fix {
  /** Stable id for analytics + dedupe. */
  ruleId: string;
  /** Estimated point gain if fixed (= rule weight - current score). */
  points: number;
  /** Bilingual label, Arabic first since this is a GCC-first product. */
  labelAr: string;
  labelEn: string;
  /** 'high' for losses > 7 pts; 'med' 3-7; 'low' < 3. Drives badge color. */
  severity: 'high' | 'med' | 'low';
  /** Optional: which section + which item the issue points to, so the
   *  UI can deep-link to the right edit field. Absent when the fix is
   *  CV-wide (e.g. length, contact completeness). */
  target?: {
    section:
      | 'header'
      | 'summary'
      | 'experience'
      | 'education'
      | 'skills'
      | 'languages'
      | 'contact'
      | 'gcc'
      | 'photo'
      | 'overall';
    itemId?: string; // for items with stable ids (experience[i].id)
  };
}

/**
 * Result of one rule's evaluation.
 *   - score: how many points the user earned, in [0, weight]
 *   - fix: optional suggestion if score < weight
 */
export interface RuleResult {
  score: number;
  fix?: Fix;
}

/**
 * Categories that group rules in the UI breakdown. Matches the Rezi
 * categorization used in 2026 industry research (Content, Format,
 * Optimization) plus a GCC-specific category for the photo + national
 * fields signal.
 */
export type RuleCategory = 'content' | 'format' | 'optimization';

/**
 * Optional live-session context the scorer can use to sharpen a rule.
 * Everything here is OPTIONAL — the score must stay fully computable from
 * Profile + Document alone (the badge renders before any AI tool runs).
 */
export interface AtsScoreContext {
  /**
   * Output of the JD-match flow (matched + missing keywords for the job
   * description the user pasted). When present, the keyword-coverage rule
   * scores REAL coverage against the target job instead of the structural
   * heuristic. Mirrors the editor store's `jdHighlight` shape.
   */
  jd?: { matched: string[]; missing: string[] } | null;
}

/**
 * Rule definition. Each rule is pure: same Profile + Document (+ context) =
 * same result, no I/O, no LLM. New rules are added by appending to the
 * RULES array in rules.ts.
 */
export interface AtsRule {
  /** Stable id (e.g. 'action-verbs', 'quantification'). */
  id: string;
  /** Max points this rule can contribute. Sum of all weights = 100. */
  weight: number;
  category: RuleCategory;
  /** Bilingual short name shown in the breakdown ("Action Verbs"). */
  nameAr: string;
  nameEn: string;
  /**
   * Evaluator. Returns { score: 0..weight, fix?: Fix }. The runner
   * clamps score to [0, weight] defensively so a buggy rule can't
   * push the total over 100.
   */
  evaluate: (profile: Profile, document: Document, ctx?: AtsScoreContext) => RuleResult;
}

/**
 * Final result the scorer hands back to the UI.
 */
export interface AtsScoreResult {
  /** Overall 0-100 (sum of clamped rule scores, then clamped). */
  total: number;
  /** Bucket for color-coding: red < 60, amber 60-79, green >= 80. */
  tier: 'red' | 'amber' | 'green';
  /** Per-rule breakdown, sorted by category. */
  dimensions: Array<{
    id: string;
    nameAr: string;
    nameEn: string;
    category: RuleCategory;
    score: number;
    weight: number;
    /** Percentage of full marks, for progress bars: 0-100. */
    pct: number;
  }>;
  /** Actionable fixes, sorted by points descending. */
  fixes: Fix[];
  /** When the score was computed (ms epoch). Used for cache invalidation. */
  computedAt: number;
}
