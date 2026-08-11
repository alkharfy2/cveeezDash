/**
 * Combine per-source candidates into the report the review dialog renders.
 *
 * "Merge" is a misnomer kept for familiarity: nothing is fused. Candidates are
 * ordered, the best one is SUGGESTED, and the moderator decides. See ./types.ts.
 */

import { checkCompleteness, type CvDataInput } from '@/lib/funnel/completeness';
import {
  FIELD_LABEL,
  SOURCE_PRECEDENCE,
  type FieldCandidate,
  type HarvestCandidates,
  type HarvestField,
  type HarvestNotice,
  type HarvestReport,
} from './types';

/** Fold several per-source maps into one, keeping every candidate. */
export function combine(...maps: HarvestCandidates[]): HarvestCandidates {
  const out: HarvestCandidates = {};
  for (const map of maps) {
    for (const [field, list] of Object.entries(map) as [HarvestField, FieldCandidate[]][]) {
      const into = (out[field] ||= []);
      for (const c of list) {
        // Duplicate text across sources is corroboration; keep the
        // higher-precedence one and drop the echo.
        if (into.some((x) => x.value.trim() === c.value.trim())) continue;
        into.push(c);
      }
    }
  }

  for (const field of Object.keys(out) as HarvestField[]) {
    out[field]!.sort((a, b) => {
      const p = SOURCE_PRECEDENCE.indexOf(a.source) - SOURCE_PRECEDENCE.indexOf(b.source);
      if (p !== 0) return p;
      // Within a source, prefer the more confident, then the RICHER answer.
      // Length as a tiebreak is crude everywhere except here: for experience and
      // education a longer answer is almost always the more complete one, and a
      // truncated "محاسب" beating "محاسب أول في سوداتيل ٢٠١٩-٢٠٢٤" would be the
      // single most annoying failure of this feature.
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return b.value.length - a.value.length;
    });
  }
  return out;
}

/** The pre-ticked pick per field: the first candidate after ordering. */
export function suggest(candidates: HarvestCandidates): Partial<Record<HarvestField, string>> {
  const out: Partial<Record<HarvestField, string>> = {};
  for (const [field, list] of Object.entries(candidates) as [HarvestField, FieldCandidate[]][]) {
    if (list.length) out[field] = list[0].value;
  }
  return out;
}

export function buildReport(
  candidates: HarvestCandidates,
  notices: HarvestNotice[],
  stats: HarvestReport['stats'],
): HarvestReport {
  const suggested = suggest(candidates);

  // Score the SUGGESTION, not the union of everything found. The moderator is
  // about to accept these values, so "can we generate a CV?" has to be asked of
  // exactly them — counting a field as present because some rejected candidate
  // mentioned it would report a completeness the task will not actually have.
  const gate = checkCompleteness(suggested as CvDataInput);

  return {
    candidates,
    suggested,
    notices,
    stats,
    completeness: {
      canGenerate: gate.canGenerate,
      score: gate.score,
      // FIELD NAMES, not `g.ask`.
      //
      // `ask` is the funnel's question TO THE CLIENT, phrased in the second
      // person — "ابعتلي إيميلك". Showing that to a moderator reads as the
      // system addressing them, and it is long enough that three gaps become an
      // unreadable strip. The moderator needs the noun: "ناقص: الإيميل • الخبرة".
      blocking: gate.blocking.map((g) => FIELD_LABEL[g.field as HarvestField] || String(g.field)),
      soft: gate.soft.map((g) => FIELD_LABEL[g.field as HarvestField] || String(g.field)),
    },
  };
}
