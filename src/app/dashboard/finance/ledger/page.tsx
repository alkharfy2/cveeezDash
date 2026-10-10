'use client';
import { Unauthorized } from '@/components/ds/unauthorized';
import { can } from '@/lib/access/capabilities';
import { useEffect, useState } from 'react';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, StatCard, FilterBar, DataTable, MoneyText, Section } from '@/components/ds';
import { CalendarDays } from 'lucide-react';
import type { ReconcileReport } from '@/lib/money/reconcile';
export default function LedgerPage() {
  const { user } = useUser();
  const [reports, setReports] = useState<ReconcileReport[]>([]);
  const [date, setDate] = useState('');
  const [clean, setClean] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!can(user, 'ledger.view')) return;
    let active = true;
    apiFetch('/api/finance/ledger').then(async r => {
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      if (active) { setReports(data.reports); setClean(data.cleanDays); setDate(data.reports[0]?.date || ''); }
    }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user]);
  if (!user) return <p role="status">جاري التحميل…</p>;
  if (!can(user, 'ledger.view')) return <Unauthorized />;
  const selected = reports.find(r => r.date === date);
  return <main dir="rtl" className="p-4 md:p-6 space-y-6 text-start text-text min-w-0">
    <PageHeader title="دفتر الفلوس (تجريبي)" description="مقارنة يومية تراكمية مع إجماليات المهام والطلبات — وضع الظل" />
    <StatCard label="أيام الظل المتتالية بلا فروق" value={clean} icon={<CalendarDays className="h-5 w-5 text-info" />} variant="default" />
    <FilterBar><label>اليوم<select className="block w-full rounded-lg border border-border bg-surface text-text p-2.5 focus:ring-2 focus:ring-primary" value={date} onChange={e => setDate(e.target.value)}>{reports.map(r => <option key={r.date} value={r.date}>{r.date}</option>)}</select></label></FilterBar>
    {error && <p role="alert" className="text-danger font-medium">{error}</p>}
    <Section title="الفروق"><DataTable loading={loading} data={selected?.mismatches || []} rowKey={r => r.targetType + r.targetId} columns={[
      { header: 'النوع', cell: r => r.targetType === 'task' ? 'مهمة' : 'طلب' },
      { header: 'المعرف', cell: r => r.targetId },
      { header: 'الإجمالي الحالي', cell: r => <MoneyText amount={r.expected} /> },
      { header: 'دفتر الفلوس', cell: r => <MoneyText amount={r.ledger} /> },
      { header: 'الفرق', cell: r => <MoneyText amount={r.diff} /> },
      { header: 'السبب المحتمل', cell: r => r.likelyCause },
    ]} mobileCardFallback={r => (
      <article className="rounded-xl border border-border bg-surface p-4 space-y-3 text-start text-text">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-full bg-info/10 px-2 py-0.5 text-sm text-info">{r.targetType === 'task' ? 'مهمة' : 'طلب'}</span>
          <bdi className="font-mono text-sm">{r.targetId}</bdi>
        </div>
        <dl className="grid grid-cols-2 gap-3">
          <div><dt className="text-xs text-text-muted">الإجمالي الحالي</dt><dd className="mt-1"><MoneyText amount={r.expected} /></dd></div>
          <div><dt className="text-xs text-text-muted">دفتر الفلوس</dt><dd className="mt-1"><MoneyText amount={r.ledger} /></dd></div>
          <div className="col-span-2"><dt className="text-xs text-text-muted">الفرق</dt><dd className="mt-1 font-bold text-danger"><MoneyText amount={r.diff} /></dd></div>
        </dl>
        <div className="border-t border-border pt-3"><p className="text-xs text-text-muted">السبب المحتمل</p><p className="mt-1 break-words text-sm">{r.likelyCause}</p></div>
      </article>
    )} /></Section>
  </main>;
}
