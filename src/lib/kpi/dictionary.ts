import { z } from 'zod';

const indicatorSchema = z.object({
  id: z.number().int().min(1).max(13), name: z.string().min(1).max(100),
  weight: z.number().min(0).max(100), target: z.number().finite().positive(),
  cap: z.number().positive().max(10),
  scaling: z.enum(['cycle', 'pm', 'active', 'fixed']),
}).strict();
export const dictionarySchema = z.object({
  baselineDays: z.number().int().positive().max(366),
  indicators: z.array(indicatorSchema).length(13),
  replyBands: z.array(z.object({ seconds: z.number().finite().positive(), achievement: z.number().min(0).max(1) }).strict()).length(3),
  ratingThresholds: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  quality: z.object({ delivery: z.number().positive(), followup: z.number().positive(), review: z.number().positive() }).strict(),
  missingInputs: z.enum(['normalize', 'zero']),
}).strict().superRefine((d, ctx) => {
  if (d.indicators.some((r, index) => r.id !== index + 1) || Math.abs(d.indicators.reduce((sum, r) => sum + r.weight, 0) - 100) > .000001)
    ctx.addIssue({ code: 'custom', message: 'المؤشرات بالترتيب والأوزان مجموعها 100' });
  if (d.indicators[5].target !== d.replyBands[0].seconds) ctx.addIssue({ code: 'custom', message: 'هدف أول رد لازم يساوي أول حد في جدول الرد' });
  if (!(d.ratingThresholds[0] > d.ratingThresholds[1] && d.ratingThresholds[1] > d.ratingThresholds[2]) || d.replyBands.some((b, index) => index > 0 && b.seconds <= d.replyBands[index - 1].seconds))
    ctx.addIssue({ code: 'custom', message: 'الحدود غير مرتبة' });
});
export type KpiDictionary = z.infer<typeof dictionarySchema>;
export const KPI_DICTIONARY: KpiDictionary = {
  baselineDays: 26,
  indicators: [
    { id: 1, name: 'المبيعات المحصلة', weight: 25, target: 30000, cap: 1.2, scaling: 'cycle' },
    { id: 2, name: 'نسخ برومبت ماستر', weight: 10, target: 2, cap: 1.2, scaling: 'pm' },
    { id: 3, name: 'الاتفاقيات', weight: 10, target: 5, cap: 1.4, scaling: 'cycle' },
    { id: 4, name: 'جهات التواصل', weight: 5, target: 40, cap: 1, scaling: 'cycle' },
    { id: 5, name: 'البيع المتبادل', weight: 5, target: 15, cap: 1.2, scaling: 'cycle' },
    { id: 6, name: 'متوسط أول رد', weight: 10, target: 80, cap: 1, scaling: 'fixed' },
    { id: 7, name: 'الدقائق النشطة', weight: 10, target: 300, cap: 1, scaling: 'active' },
    { id: 8, name: 'التحويل', weight: 5, target: .3, cap: 1.2, scaling: 'fixed' },
    { id: 9, name: 'الجودة', weight: 5, target: 1, cap: 1, scaling: 'fixed' },
    { id: 10, name: 'الكورسات', weight: 4, target: 4, cap: 1, scaling: 'fixed' },
    { id: 11, name: 'الإنجليزي', weight: 4, target: 85, cap: 1, scaling: 'fixed' },
    { id: 12, name: 'الكتابة', weight: 3, target: 35, cap: 1, scaling: 'fixed' },
    { id: 13, name: 'اختبارات المنصات', weight: 4, target: .85, cap: 1, scaling: 'fixed' },
  ],
  replyBands: [{ seconds: 80, achievement: 1 }, { seconds: 100, achievement: .75 }, { seconds: 120, achievement: .5 }],
  ratingThresholds: [90, 75, 60], quality: { delivery: .95, followup: .9, review: 4 },
  missingInputs: 'normalize',
};
export const FALLBACK_POLICY_ID = 'code-v1';
export function compositeQuality(i: { deliveries: number; delivered: number; followups: number; followed: number; review: number }, d = KPI_DICTIONARY) {
  return ((i.deliveries ? Math.min(i.delivered / i.deliveries / d.quality.delivery, 1) : 1)
    + (i.followups ? Math.min(i.followed / i.followups / d.quality.followup, 1) : 1)
    + Math.min(i.review / d.quality.review, 1)) / 3;
}
