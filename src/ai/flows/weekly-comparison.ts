'use server';
/**
 * @fileOverview AI Weekly Comparison Report — compares this week vs last week
 * and generates an Arabic analysis with improvements, regressions,
 * top improver, top rejection reason, and recommendations.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const WeeklyComparisonInputSchema = z.object({
  completedThisWeek: z.number().describe('Tasks completed this week'),
  completedLastWeek: z.number().describe('Tasks completed last week'),
  rejectionsThisWeek: z.number().describe('Rejections this week'),
  rejectionsLastWeek: z.number().describe('Rejections last week'),
  avgDeliveryThisWeek: z.number().describe('Average delivery hours this week'),
  avgDeliveryLastWeek: z.number().describe('Average delivery hours last week'),
  delayedThisWeek: z.number().describe('Delayed tasks this week'),
  delayedLastWeek: z.number().describe('Delayed tasks last week'),
  activeDesigners: z.number().describe('Number of active designers'),
  topRejectionReason: z.string().optional().describe('Most common rejection reason this week'),
  designerHighlights: z.array(z.object({
    name: z.string(),
    completedThisWeek: z.number(),
    completedLastWeek: z.number(),
    rejRateThisWeek: z.number(),
    rejRateLastWeek: z.number(),
    isTrainee: z.boolean(),
  })).describe('Per-designer comparison data'),
});

export type WeeklyComparisonInput = z.infer<typeof WeeklyComparisonInputSchema>;

const WeeklyComparisonOutputSchema = z.object({
  report: z.string().describe('Full weekly comparison report text in Arabic'),
});

export type WeeklyComparisonOutput = z.infer<typeof WeeklyComparisonOutputSchema>;

export async function generateWeeklyComparison(
  input: WeeklyComparisonInput
): Promise<WeeklyComparisonOutput> {
  return weeklyComparisonFlow(input);
}

const WEEKLY_PROMPT = `أنت محلل أداء فرق التصميم في شركة Cveeez لصناعة السير الذاتية.

اكتب تقرير أسبوعي مقارن بالعربي يتضمن:

1. **ملخص الأسبوع** — جملتين عن الأداء العام
2. **أهم التحسينات** — ما تحسّن هذا الأسبوع مقارنة بالأسبوع الماضي
3. **أهم التراجعات** — ما تراجع وأسبابه المحتملة
4. **أكتر مصمم تحسّن** — من حقق أكبر تقدم (اذكر اسمه والأرقام)
5. **أكتر سبب رفض** — وتحليل ليه بيتكرر
6. **حالة المتدربين** — أداء المصممين المتدربين إن وُجدوا
7. **توصيات الأسبوع القادم** — 3-5 نقاط عملية قابلة للتنفيذ

**بيانات هذا الأسبوع:**
- مكتملة: {{completedThisWeek}} (الأسبوع الماضي: {{completedLastWeek}})
- مرفوضة: {{rejectionsThisWeek}} (الأسبوع الماضي: {{rejectionsLastWeek}})
- متوسط التسليم: {{avgDeliveryThisWeek}}h (الأسبوع الماضي: {{avgDeliveryLastWeek}}h)
- متأخرة: {{delayedThisWeek}} (الأسبوع الماضي: {{delayedLastWeek}})
- مصممين فعالين: {{activeDesigners}}
- أكتر سبب رفض: {{topRejectionReason}}

**بيانات المصممين:**
{{#each designerHighlights}}
- {{name}}{{#if isTrainee}} (متدرب){{/if}}: مكتمل {{completedThisWeek}} (سابق: {{completedLastWeek}}) | رفض {{rejRateThisWeek}}% (سابق: {{rejRateLastWeek}}%)
{{/each}}

اكتب التقرير بأسلوب مهني واضح ومختصر. استخدم أرقام فعلية. لا تخترع بيانات.
إذا كانت النتائج متشابهة بين الأسبوعين، قل ذلك صراحة.`;

const weeklyComparisonPrompt = ai.definePrompt({
  name: 'weeklyComparisonPrompt',
  input: { schema: WeeklyComparisonInputSchema },
  output: { schema: WeeklyComparisonOutputSchema },
  prompt: WEEKLY_PROMPT,
});

const weeklyComparisonFlow = ai.defineFlow(
  {
    name: 'weeklyComparisonFlow',
    inputSchema: WeeklyComparisonInputSchema,
    outputSchema: WeeklyComparisonOutputSchema,
  },
  async (input) => {
    const { output } = await weeklyComparisonPrompt(input);
    return output!;
  }
);
