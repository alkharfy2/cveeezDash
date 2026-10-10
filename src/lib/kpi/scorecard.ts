import type { Provenance } from './provenance';
export const FIRST_REPLY_TARGET_SEC = 80;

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
export function ratingBand(score: number) {
  return score >= 90 ? 'ممتاز' : score >= 75 ? 'جيد جدًا' : score >= 60 ? 'مقبول' : 'يحتاج تحسين';
}
export function scorecard(i: ScorecardInput) {
  const ratio = i.workingDays / 26;
  const targetActive = 300 * Math.max(0, i.workingDays - i.approvedLeaveDays - i.absenceDays);
  const definitions: [string, number, number | undefined | null, number, number][] = [
    ['المبيعات المحصلة', 25, i.collected, 30000 * ratio, 1.2],
    ['نسخ برومبت ماستر', 10, i.pmCopies, i.pmTargetPerDay * i.workingDays, 1.2],
    ['الاتفاقيات', 10, i.prAgreements, 5 * ratio, 1.4],
    ['جهات التواصل', 5, i.prContacts, 40 * ratio, 1],
    ['البيع المتبادل', 5, i.crossSell, 15 * ratio, 1.2],
    ['متوسط أول رد', 10, i.firstReplyMeanSec, FIRST_REPLY_TARGET_SEC, 1],
    ['الدقائق النشطة', 10, i.activeMinutes, targetActive, 1],
    ['التحويل', 5, i.customers ? i.boughtCustomers / i.customers : null, .3, 1.2],
    ['الجودة', 5, i.quality, 1, 1],
    ['الكورسات', 4, i.courses, 4, 1],
    ['الإنجليزي', 4, i.english, 85, 1],
    ['الكتابة', 3, i.typing, 35, 1],
    ['اختبارات المنصات', 4, i.platformTests, .85, 1],
  ];
  const rows = definitions.map(([name, weight, value, target, cap], index) => {
    const achievement = value == null || target <= 0 ? null : index === 5
      ? value <= FIRST_REPLY_TARGET_SEC ? 1 : value <= 100 ? .75 : value <= 120 ? .5 : 0
      : Math.min(Math.max(0, value) / target, cap);
    const provenance: Provenance = achievement === null ? { source: 'na' } : i.provenance?.[index + 1] ?? { source: 'measured' };
    return { id: index + 1, name, weight, value: value ?? null, target, cap, achievement, ...provenance };
  });
  const applicableWeight = rows.reduce((s, r) => s + (r.achievement === null ? 0 : r.weight), 0);
  const score = applicableWeight ? rows.reduce((s, r) => s + (r.achievement ?? 0) * r.weight, 0) / applicableWeight * 100 : null;
  return { rows, applicableWeight, score, rating: score === null ? 'N/A' : ratingBand(score), targetActive };
}
