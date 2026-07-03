// Small helpers for the academy simulation (server-side).
import type { SimGrade } from '@/lib/academy/grading';
import { DIMENSIONS } from '@/lib/academy/grading';
import type { EffectiveThresholds } from '@/lib/academy/thresholds';

export interface SimTurn { role: 'customer' | 'trainee'; text: string; at: number; latencyMs?: number; }

export function formatHistory(turns: { role: string; text: string }[]): string {
  return turns.map((t) => `${t.role === 'customer' ? 'العميل' : 'المودريتور'}: ${t.text}`).join('\n');
}

export function avgLatency(turns: { role: string; latencyMs?: number }[]): number {
  const lats = turns
    .filter((t) => t.role === 'trainee' && typeof t.latencyMs === 'number')
    .map((t) => t.latencyMs as number);
  return lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : 0;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

// ── Stage-2 orchestration (pure, no I/O) ──────────────────────────────────────

export interface CoachingAggregate {
  perDimensionAvg: Record<string, number>;
  hardFailFrequency: number;
  reachedCloseRate: number;
  avgLatencyMs: number;
  patternNotes: string[];
}

/** Aggregate a batch of graded sims into a coaching report (fired every COACHING_CADENCE). */
export function aggregateCoaching(grades: SimGrade[]): CoachingAggregate {
  const n = grades.length || 1;
  const perDimensionAvg: Record<string, number> = {};
  for (const D of DIMENSIONS) {
    const scores = grades.map((g) => g.dimensions.find((d) => d.key === D.key)?.score ?? 0);
    perDimensionAvg[D.key] = round1(scores.reduce((a, b) => a + b, 0) / n);
  }
  const hardFailFrequency = round2(grades.filter((g) => g.hardFails.length > 0).length / n);
  const reachedCloseRate = round2(grades.filter((g) => g.reachedClose).length / n);
  const avgLatencyMs = Math.round(grades.reduce((a, g) => a + (g.avgLatencyMs || 0), 0) / n);

  const notes: string[] = [];
  const ranked = DIMENSIONS
    .map((D) => ({ label: D.label, avg: perDimensionAvg[D.key] }))
    .sort((a, b) => a.avg - b.avg);
  for (const r of ranked.slice(0, 2)) if (r.avg < 2) notes.push(`نقطة ضعف متكررة: ${r.label} (متوسط ${r.avg}/3).`);
  if (hardFailFrequency > 0) notes.push(`أخطاء جسيمة في ${Math.round(hardFailFrequency * 100)}% من المحادثات — راجع الأسعار/الضمان.`);
  if (reachedCloseRate < 0.5) notes.push(`نسبة الوصول للإغلاق ${Math.round(reachedCloseRate * 100)}% — لازم تقفل أكتر.`);
  if (!notes.length) notes.push('أداء ثابت — حافظ على المستوى وزوّد سرعة الإغلاق.');
  return { perDimensionAvg, hardFailFrequency, reachedCloseRate, avgLatencyMs, patternNotes: notes };
}

export interface Stage2UnlockEval {
  unlock: boolean; avgWeighted: number; closeRate: number; hardFailsInWindow: number; totalGraded: number;
}

/** Soft formative unlock: rolling window over the last t.stage2Window graded sims. */
export function evaluateStage2Unlock(gradesChrono: SimGrade[], totalGraded: number, t: EffectiveThresholds): Stage2UnlockEval {
  const window = gradesChrono.slice(-t.stage2Window);
  const n = window.length || 1;
  const avgWeighted = Math.round(window.reduce((a, g) => a + g.weightedScore, 0) / n);
  const closeRate = window.filter((g) => g.reachedClose).length / n;
  const hardFailsInWindow = window.filter((g) => g.hardFails.length > 0).length;
  const unlock =
    totalGraded >= t.stage2MinSims &&
    window.length >= t.stage2Window &&
    avgWeighted >= t.stage2UnlockAvg &&
    hardFailsInWindow === 0 &&
    closeRate >= t.stage2UnlockCloseRate;
  return { unlock, avgWeighted, closeRate: round2(closeRate), hardFailsInWindow, totalGraded };
}

// ── Stage-3 adaptive-stopping classifier (pure, no I/O) ───────────────────────

export interface ExamResultLite { weightedScore: number; hardFailCount: number; reachedClose: boolean; }
export interface ExamClassification {
  outcome: 'pass' | 'fail' | 'borderline' | 'continue';
  mean: number; sd: number; margin: number; closeRate: number; hardFailConvos: number; n: number;
}

/**
 * Adaptive stopping over a battery of graded exam conversations (SEM-margin stability proxy).
 * PROVISIONAL cut — see thresholds.ts. Deterministic + unit-testable; NO Firestore access.
 */
export function classifyExam(results: ExamResultLite[], t: EffectiveThresholds): ExamClassification {
  const n = results.length;
  const scores = results.map((r) => r.weightedScore);
  const mean = n ? scores.reduce((a, b) => a + b, 0) / n : 0;
  const variance = n > 1 ? scores.reduce((a, s) => a + (s - mean) ** 2, 0) / (n - 1) : 0;
  const sd = Math.max(Math.sqrt(variance), t.stage3SdFloor);
  const margin = n ? (t.stage3SemK * sd) / Math.sqrt(n) : Infinity;
  const closeRate = n ? results.filter((r) => r.reachedClose).length / n : 0;
  const hardFailConvos = results.filter((r) => r.hardFailCount > 0).length;
  const cut = t.stage3Cut, band = t.stage3BorderlineBand, closeMin = t.stage3CloseMin;
  const base = { mean: round1(mean), sd: round1(sd), margin: round1(margin), closeRate: round2(closeRate), hardFailConvos, n };

  if (n < t.stage3MinBattery) return { outcome: 'continue', ...base };
  if (hardFailConvos >= 2) return { outcome: 'fail', ...base };
  if (mean - margin >= cut + band && closeRate >= closeMin && hardFailConvos === 0) return { outcome: 'pass', ...base };
  if (mean + margin <= cut - band) return { outcome: 'fail', ...base };
  if (n >= t.stage3MaxBattery) {
    if (mean >= cut && hardFailConvos === 0 && closeRate >= closeMin) return { outcome: 'pass', ...base };
    if (Math.abs(mean - cut) <= band || hardFailConvos === 1 || (mean >= cut && closeRate < closeMin)) {
      return { outcome: 'borderline', ...base };
    }
    return { outcome: 'fail', ...base };
  }
  return { outcome: 'continue', ...base };
}
