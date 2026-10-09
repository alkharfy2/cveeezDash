'use client';
import { DataTable, Section, TrendSparkline, fmtNumber, fmtMoney } from '@/components/ds';
import type { PrivatePerformance } from '@/lib/kpi/performance';
export const formatMetric = (value: number | null) => value === null ? '—' : fmtNumber(value);
export function PerformanceDetails({ data, format = formatMetric }: { format?: typeof formatMetric; data: Pick<PrivatePerformance, 'weekly' | 'scorecard'> }) {
  return <>
    <Section title="التطور أسبوع بأسبوع">
      <TrendSparkline values={data.weekly.map(w => w.activeMinutes)} label="الدقائق النشطة أسبوعيًا" />
      <DataTable data={data.weekly} rowKey={w => w.startYmd} columns={[
        { header: 'الأسبوع (النهاية غير داخلة)', cell: w => w.startYmd + ' — ' + w.endYmdExclusive },
        { header: 'أول رد (ث)', cell: w => format(w.meanSec) },
        { header: 'الوسيط (ث)', cell: w => format(w.medianSec) },
        { header: 'نشاط (د)', cell: w => format(w.activeMinutes) },
        { header: 'عملاء مختلفون', cell: w => format === formatMetric ? w.distinctCustomers : format(w.distinctCustomers) },
        { header: 'تأخير الرد (د)', cell: w => format(w.replyDelayMinutes) },
        { header: 'تأخير البداية (د)', cell: w => format(w.lateStartMinutes) }
      ]} />
    </Section>
    <Section title="تفاصيل التقييم">
      <p className="text-sm text-text-muted">الإنجاز هو القيمة مقارنة بالهدف، مع سقف لكل مؤشر. أول رد: {format === formatMetric ? 'حتى ٨٠ ثانية ١٠٠٪، حتى ١٠٠ ثانية ٧٥٪، حتى ١٢٠ ثانية ٥٠٪.' : 'حتى 80 ثانية 100٪، حتى 100 ثانية 75٪، حتى 120 ثانية 50٪.'} التقييم الحالي يعتمد على الأوزان المتاحة فقط؛ الشرطة تعني عدم وجود قياس.</p>
      <DataTable data={data.scorecard.rows} rowKey={r => r.id} columns={[
        { header: 'المؤشر', cell: r => r.name },
        { header: 'القيمة', cell: r => r.value === null ? '—' : r.id === 1 ? fmtMoney(r.value) : [8, 9, 13].includes(r.id) ? fmtNumber(r.value * 100, 1) + '٪' : format(r.value) },
        { header: 'الهدف', cell: r => r.id === 1 ? fmtMoney(r.target) : [8, 9, 13].includes(r.id) ? fmtNumber(r.target * 100, 1) + '٪' : format(r.target) },
        { header: 'الوزن', cell: r => format === formatMetric ? r.weight : format(r.weight) },
        { header: 'الإنجاز', cell: r => r.achievement === null ? '—' : fmtNumber(r.achievement * 100, 1) + '٪' }
      ]} />
    </Section>
  </>;
}
