'use client';
import { DataTable, Section, TrendSparkline } from '@/components/ds';
import type { PrivatePerformance } from '@/lib/kpi/performance';
export const formatMetric = (value: number | null) => value === null ? '—' : value.toLocaleString('ar-EG', { maximumFractionDigits: 1 });
export function PerformanceDetails({ data }: { data: Pick<PrivatePerformance, 'weekly' | 'scorecard'> }) {
  return <>
    <Section title="التطور أسبوع بأسبوع">
      <TrendSparkline values={data.weekly.map(w => w.activeMinutes)} label="الدقائق النشطة أسبوعيًا" />
      <DataTable data={data.weekly} rowKey={w => w.startYmd} columns={[
        { header: 'الأسبوع (النهاية غير داخلة)', cell: w => w.startYmd + ' — ' + w.endYmdExclusive },
        { header: 'أول رد (ث)', cell: w => formatMetric(w.meanSec) },
        { header: 'الوسيط (ث)', cell: w => formatMetric(w.medianSec) },
        { header: 'نشاط (د)', cell: w => formatMetric(w.activeMinutes) },
        { header: 'عملاء مختلفون', cell: w => w.distinctCustomers },
        { header: 'تأخير الرد (د)', cell: w => formatMetric(w.replyDelayMinutes) },
        { header: 'تأخير البداية (د)', cell: w => formatMetric(w.lateStartMinutes) }
      ]} />
    </Section>
    <Section title="تفاصيل التقييم">
      <p className="text-sm text-text-muted">الإنجاز هو القيمة مقارنة بالهدف، مع سقف لكل مؤشر. أول رد: حتى ٨٠ ثانية ١٠٠٪، حتى ١٠٠ ثانية ٧٥٪، حتى ١٢٠ ثانية ٥٠٪. التقييم الحالي يعتمد على الأوزان المتاحة فقط؛ الشرطة تعني عدم وجود قياس.</p>
      <DataTable data={data.scorecard.rows} rowKey={r => r.id} columns={[
        { header: 'المؤشر', cell: r => r.name },
        { header: 'القيمة', cell: r => formatMetric(r.value) },
        { header: 'الهدف', cell: r => formatMetric(r.target) },
        { header: 'الوزن', cell: r => r.weight },
        { header: 'الإنجاز', cell: r => r.achievement === null ? '—' : formatMetric(r.achievement * 100) + '٪' }
      ]} />
    </Section>
  </>;
}
