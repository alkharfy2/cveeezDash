/**
 * ATS Scorer — runs every rule in rules.ts against a Profile +
 * Document and returns the aggregate score + ranked fixes.
 *
 * Pure: no I/O, no LLM, no caching. The editor reruns it on every
 * profile/document change inside a useMemo so the score updates live
 * without external orchestration. Sub-millisecond on a populated
 * profile.
 */

import type { Profile, Document } from '../schema';
import { RULES, isEssentiallyEmpty } from './rules';
import type { AtsScoreResult, AtsScoreContext } from './types';

/**
 * Compute the overall ATS score and per-rule breakdown for the given
 * Profile + Document. Defensive: any rule that throws is treated as
 * 0 / weight (with no fix) so a single buggy rule can't crash the
 * editor. Errors are logged to console.warn for debug.
 *
 * `ctx` is optional live-session context (e.g. the JD-match result) that
 * lets rules score against the user's REAL target job when available.
 */
export function computeAtsScore(
  profile: Profile,
  document: Document,
  ctx?: AtsScoreContext,
): AtsScoreResult {
  const dimensions: AtsScoreResult['dimensions'] = [];
  const fixes: AtsScoreResult['fixes'] = [];
  let total = 0;

  for (const rule of RULES) {
    let score = 0;
    try {
      const result = rule.evaluate(profile, document, ctx);
      // Defensive clamp — a buggy rule can't push the total > 100
      score = Math.max(0, Math.min(rule.weight, result.score));
      if (result.fix) fixes.push(result.fix);
    } catch (e) {
      // Don't fail the whole score because of one bad rule

      console.warn(`[ats-score] rule "${rule.id}" threw:`, e);
    }
    total += score;
    dimensions.push({
      id: rule.id,
      nameAr: rule.nameAr,
      nameEn: rule.nameEn,
      category: rule.category,
      score,
      weight: rule.weight,
      pct: Math.round((score / rule.weight) * 100),
    });
  }

  // Final clamp + round (no decimals shown in UI)
  total = Math.round(Math.max(0, Math.min(100, total)));
  // An essentially-empty profile would emit half a dozen per-rule fixes
  // ("add bullets", "add skills", "add contact"…) that all mean the same
  // thing. Collapse them into ONE honest "add your content" suggestion.
  if (isEssentiallyEmpty(profile)) {
    fixes.length = 0;
    fixes.push({
      ruleId: 'add-content',
      points: Math.max(1, 100 - total),
      severity: 'high',
      labelAr: 'أضف محتوى سيرتك أولاً — ملخص قصير، خبرة واحدة بنقاطها، وقائمة مهاراتك',
      labelEn: 'Add your CV content first — a short summary, one experience with bullets, and your skills',
      target: { section: 'overall' },
    });
  }
  // Rank fixes by largest point gain first — that's what we surface
  fixes.sort((a, b) => b.points - a.points);

  const tier: AtsScoreResult['tier'] = total >= 80 ? 'green' : total >= 60 ? 'amber' : 'red';

  return {
    total,
    tier,
    dimensions,
    fixes,
    computedAt: Date.now(),
  };
}

/**
 * Sanity test invariant: sum of rule weights must equal 100. Called
 * once at module load in dev so a wrong-weight rule trips the editor
 * immediately. In production this is a no-op (the test still runs but
 * the assertion message is swallowed).
 */
export function assertWeightsSumTo100(): void {
  const sum = RULES.reduce((acc, r) => acc + r.weight, 0);
  if (sum !== 100 && typeof window !== 'undefined') {

    console.error(`[ats-score] rule weights sum to ${sum}, expected 100`);
  }
}
if (process.env.NODE_ENV !== 'production') {
  assertWeightsSumTo100();
}
