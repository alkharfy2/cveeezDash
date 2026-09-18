/**
 * Conversation score v2 — the model shared by the cron (writer), the API and
 * the pages (readers). Client-safe: no Firebase, no AI imports.
 *
 * A conversation gets five criteria at 0–20 each (see
 * src/ai/flows/conversation-score.ts) plus an outcome (sold or not). The total
 * is a weighted 0–100; weights live in Firestore
 * (`conversation_score_settings/config`) so the owner can tune them without a
 * deploy — defaults here are equal, with the outcome at a quarter weight so a
 * lead that was never going to buy costs the moderator little.
 *
 * Payroll linkage is deliberately NOT here: the owner decided (18-Sep-2026) to
 * calibrate for two weeks first. `conversation_quality` (v1, what payroll
 * reads) is no longer written.
 */

export const SCORE_CRITERIA = ['discovery', 'valueAndObjections', 'closingAndFollowUp', 'responsiveness', 'policyCompliance'] as const;
export type ScoreCriterion = (typeof SCORE_CRITERIA)[number];

export const CRITERION_LABELS_AR: Record<ScoreCriterion, string> = {
  discovery: 'فهم الاحتياج',
  valueAndObjections: 'القيمة والاعتراضات',
  closingAndFollowUp: 'الإغلاق والمتابعة',
  responsiveness: 'الرد: سرعة ووضوح ولهجة',
  policyCompliance: 'الالتزام بالسياسة',
};

export type ScoreWeights = Record<ScoreCriterion, number> & { outcome: number };

export const DEFAULT_WEIGHTS: ScoreWeights = {
  discovery: 1,
  valueAndObjections: 1,
  closingAndFollowUp: 1,
  responsiveness: 1,
  policyCompliance: 1,
  outcome: 0.25,
};

export interface CriterionResult {
  score: number; // 0–20
  evidence: string;
  note: string;
}

export interface ConversationScoreDoc {
  conversationId: string;
  moderatorId: string;
  moderatorName: string;
  channel: 'official' | 'sales';
  criteria: Record<ScoreCriterion, CriterionResult>;
  /** Sold on this conversation (register-sale / owner lock) at scoring time. */
  sold: boolean;
  clientIntent: 'hot' | 'warm' | 'cold';
  summary: string;
  medianReplyMinutes: number | null;
  messageCount: number;
  /** Weighted 0–100 with the weights in force when scored. */
  total: number;
  weights: ScoreWeights;
  version: 2;
  createdAt: unknown; // Firestore Timestamp (admin or client)
  conversationLastMessageAt: unknown;
}

/** Normalise weights so criteria+outcome sum to 1, then map to 0–100. */
export function computeTotal(
  criteria: Record<ScoreCriterion, { score: number }>,
  sold: boolean,
  weights: ScoreWeights = DEFAULT_WEIGHTS,
): number {
  let wsum = 0;
  let acc = 0;
  for (const k of SCORE_CRITERIA) {
    const w = Math.max(0, Number(weights[k]) || 0);
    wsum += w;
    acc += w * (Math.min(20, Math.max(0, criteria[k]?.score ?? 0)) / 20);
  }
  const wo = Math.max(0, Number(weights.outcome) || 0);
  wsum += wo;
  acc += wo * (sold ? 1 : 0);
  if (wsum === 0) return 0;
  return Math.round((acc / wsum) * 100);
}

/** Merge a partial Firestore settings doc over the defaults (unknown keys ignored). */
export function mergeWeights(raw: Partial<Record<string, unknown>> | null | undefined): ScoreWeights {
  const out: ScoreWeights = { ...DEFAULT_WEIGHTS };
  if (!raw) return out;
  for (const k of [...SCORE_CRITERIA, 'outcome'] as const) {
    const v = Number(raw[k]);
    if (Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

/** Band for colouring — coaching language, not a verdict. */
export function scoreBand(total: number): { key: 'strong' | 'ok' | 'weak'; label: string } {
  if (total >= 75) return { key: 'strong', label: 'قوي' };
  if (total >= 50) return { key: 'ok', label: 'مقبول' };
  return { key: 'weak', label: 'محتاج تحسين' };
}

/** Which criterion drags a moderator down most over a set of scores. */
export function weakestCriterion(docs: Array<Pick<ConversationScoreDoc, 'criteria'>>): ScoreCriterion | null {
  if (!docs.length) return null;
  let worst: ScoreCriterion | null = null;
  let worstAvg = Infinity;
  for (const k of SCORE_CRITERIA) {
    const avg = docs.reduce((s, d) => s + (d.criteria?.[k]?.score ?? 0), 0) / docs.length;
    if (avg < worstAvg) { worstAvg = avg; worst = k; }
  }
  return worst;
}
