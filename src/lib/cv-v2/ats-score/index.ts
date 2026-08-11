/**
 * Barrel export for the ATS scoring system.
 *
 * Public API:
 *   computeAtsScore(profile, document) — main entry point
 *   AtsScoreResult, Fix — types consumers need
 *   RULES — exposed for tests + debug panels
 */

export { computeAtsScore } from './scorer';
export {
  RULES,
  termPresent,
  isEssentiallyEmpty,
  STRONG_VERBS_EN,
  STRONG_VERBS_AR,
  STRONG_VERB_HINTS_AR,
  normalizeArabicToken,
} from './rules';
export type { AtsScoreResult, AtsScoreContext, Fix, AtsRule, RuleCategory, RuleResult } from './types';
