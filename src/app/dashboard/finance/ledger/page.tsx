'use client';
import { Unauthorized } from '@/components/ds/unauthorized';
import { can } from '@/lib/access/capabilities';
import { useEffect, useState } from 'react';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, StatCard, FilterBar, DataTable, MoneyText, Section } from '@/components/ds';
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
  return <main dir="rtl" className="p-6 space-y-5 text-text">
    <PageHeader title="دفتر الفلوس (تجريبي)" description="مقارنة يومية تراكمية مع إجماليات المهام والطلبات — وضع الظل" />
    <StatCard label="أيام الظل المتتالية بلا فروق" value={clean} />
    <FilterBar><label>اليوم<select className="block rounded border border-border bg-surface p-2" value={date} onChange={e => setDate(e.target.value)}>{reports.map(r => <option key={r.date} value={r.date}>{r.date}</option>)}</select></label></FilterBar>
    {error && <p role="alert" className="text-danger">{error}</p>}
    <Section title="الفروق"><DataTable loading={loading} data={selected?.mismatches || []} rowKey={r => r.targetType + r.targetId} columns={[
      { header: 'النوع', cell: r => r.targetType === 'task' ? 'مهمة' : 'طلب' },
      { header: 'المعرف', cell: r => r.targetId },
      { header: 'الإجمالي الحالي', cell: r => <MoneyText amount={r.expected} /> },
      { header: 'دفتر الفلوس', cell: r => <MoneyText amount={r.ledger} /> },
      { header: 'الفرق', cell: r => <MoneyText amount={r.diff} /> },
      { header: 'السبب المحتمل', cell: r => r.likelyCause },
    ]} /></Section>
  </main>;
}
