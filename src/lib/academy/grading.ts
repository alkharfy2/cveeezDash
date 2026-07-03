// Combine the LLM grader output + deterministic hard-fails + speed into a final grade.
// Weights live here (TS), not in the prompt (spec §5). weightedScore computed in TS.
import type { HardFail } from '@/lib/academy/hard-fails';

export type { HardFail };

export interface GradedDimension {
  key: string; label: string; score: number; weight: number; evidenceQuote: string; note: string;
}

export interface SimGrade {
  dimensions: GradedDimension[];
  weightedScore: number;   // 0-100
  reachedClose: boolean;
  hardFails: HardFail[];
  avgLatencyMs: number;
  summary: string;
  verdict: 'excellent' | 'good' | 'needs_work' | 'fail';
}

export const DIMENSIONS: { key: string; weight: number; label: string }[] = [
  { key: 'rapport', weight: 15, label: 'الترحيب والرد على سؤاله' },
  { key: 'discovery', weight: 15, label: 'التشخيص قبل العرض (SPIN)' },
  { key: 'value', weight: 15, label: 'القيمة قبل السعر' },
  { key: 'product', weight: 15, label: 'المنتج المناسب للشريحة' },
  { key: 'objection', weight: 20, label: 'هندلة الاعتراض' },
  { key: 'close', weight: 20, label: 'الإغلاق' },
];

interface GraderShape {
  dimensions: { key: string; score: number; evidenceQuote: string; note: string }[];
  reachedClose: boolean;
  summary: string;
}

export function buildGrade(g: GraderShape | null, hardFails: HardFail[], avgLatencyMs: number): SimGrade {
  const map = new Map((g?.dimensions || []).map((d) => [d.key, d]));
  const dimensions: GradedDimension[] = DIMENSIONS.map((D) => {
    const gd = map.get(D.key);
    const score = gd ? Math.min(3, Math.max(0, gd.score)) : 0;
    return { key: D.key, label: D.label, weight: D.weight, score, evidenceQuote: gd?.evidenceQuote || '', note: gd?.note || '' };
  });
  const weightedScore = Math.round(dimensions.reduce((s, d) => s + (d.score / 3) * d.weight, 0));
  const reachedClose = !!g?.reachedClose;

  let verdict: SimGrade['verdict'];
  if (hardFails.length) verdict = 'fail';
  else if (weightedScore >= 85) verdict = 'excellent';
  else if (weightedScore >= 70) verdict = 'good';
  else if (weightedScore >= 50) verdict = 'needs_work';
  else verdict = 'fail';

  const summary = g?.summary || (hardFails.length ? 'فيه أخطاء جسيمة لازم تتصلّح.' : 'محتاج مراجعة.');
  return { dimensions, weightedScore, reachedClose, hardFails, avgLatencyMs, summary, verdict };
}
