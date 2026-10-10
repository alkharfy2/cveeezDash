import type { Provenance } from './provenance';
import { KPI_DICTIONARY, type KpiDictionary } from './dictionary';
export const FIRST_REPLY_TARGET_SEC = KPI_DICTIONARY.indicators[5].target;

export interface ScorecardInput {
  workingDays: number;
  approvedLeaveDays: number;
  absenceDays: number;
  pmTargetPerDay: 2 | 4;
  collected: number;
  pmCopies: number;
  prAgreements: number;
  prContacts: number;
  crossSell: number;
  firstReplyMeanSec: number | null;
  activeMinutes: number;
  customers: number;
  boughtCustomers: number;
  quality?: number;
  courses?: number;
  english?: number;
  typing?: number;
  platformTests?: number;
  provenance?: Partial<Record<number, Provenance>>;
}
export function ratingBand(score: number, dictionary = KPI_DICTIONARY) {
  const [excellent, good, acceptable] = dictionary.ratingThresholds;
  return score >= excellent ? 'ممتاز' : score >= good ? 'جيد جدًا' : score >= acceptable ? 'مقبول' : 'يحتاج تحسين';
}
export function scorecard(i: ScorecardInput, dictionary: KpiDictionary = KPI_DICTIONARY) {
  const ratio = i.workingDays / dictionary.baselineDays;
  const targetActive = dictionary.indicators[6].target * Math.max(0, i.workingDays - i.approvedLeaveDays - i.absenceDays);
  const values = [i.collected, i.pmCopies, i.prAgreements, i.prContacts, i.crossSell, i.firstReplyMeanSec,
    i.activeMinutes, i.customers ? i.boughtCustomers / i.customers : null, i.quality, i.courses, i.english, i.typing, i.platformTests];
  const rows = dictionary.indicators.map(({ id, name, weight, target: baseTarget, cap, scaling }, index) => {
    const value = values[index];
    const target = scaling === 'cycle' ? baseTarget * ratio : scaling === 'pm' ? baseTarget * (i.pmTargetPerDay / 2) * i.workingDays : scaling === 'active' ? targetActive : baseTarget;
    const achievement = value == null || target <= 0 ? null : id === 6
      ? Math.min(dictionary.replyBands.find(b => value <= b.seconds)?.achievement ?? 0, cap)
      : Math.min(Math.max(0, value) / target, cap);
    const provenance: Provenance = achievement === null ? { source: 'na' } : i.provenance?.[id] ?? { source: 'measured' };
    return { id, name, weight, value: value ?? null, target, cap, achievement, ...provenance };
  });
  const applicableWeight = rows.reduce((s, r) => s + (r.achievement === null ? 0 : r.weight), 0);
  const weighted = rows.reduce((s, r) => s + (r.achievement ?? 0) * r.weight, 0);
  const score = dictionary.missingInputs === 'zero' ? weighted : applicableWeight ? weighted / applicableWeight * 100 : null;
  return { rows, applicableWeight, score, rating: score === null ? 'N/A' : ratingBand(score, dictionary), targetActive };
}
