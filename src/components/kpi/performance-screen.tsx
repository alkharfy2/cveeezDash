'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { apiFetch } from '@/lib/api-client';
import { cycleKeyFor } from '@/lib/kpi/cycle';
import type { PrivatePerformance, TeamMember } from '@/lib/kpi/performance';
import { PageHeader, FilterBar, Section, StatCard, DataTable, StatusBadge, TrendSparkline, StateViews } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { PerformanceDetails, formatMetric as fmt } from './performance-details';

type TeamReport = { cycle: string; moderators: TeamMember[]; replyTargetSec: number };
export function PerformanceScreen({ team = false }: { team?: boolean }) {
  const { user } = useUser();
  const router = useRouter();
  const allowed = can(user, team ? 'kpi.viewTeam' : 'kpi.viewOwn');
  const [cycle, setCycle] = useState(() => cycleKeyFor(Date.now()));
  const [data, setData] = useState<PrivatePerformance | TeamReport | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setData(null);
    setError('');
    if (!allowed) return;
    let live = true;
    setBusy(true);
    apiFetch('/api/kpi/' + (team ? 'team' : 'me') + '?cycle=' + encodeURIComponent(cycle)).then(async response => {
      if (!response.ok) throw new Error('تعذر تحميل الأداء');
      const result = await response.json();
      if (live) setData(result);
    }).catch(e => { if (live) setError(e.message); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [allowed, cycle, team]);
  if (!user) return null;
  if (!allowed) return <Unauthorized />;
  const own = data && 'metrics' in data ? data : null;
  const members = data && 'moderators' in data ? data.moderators : [];
  const months: string[] = [];
  const date = new Date(cycleKeyFor(Date.now()) + '-01T00:00:00Z');
  while (date.toISOString().slice(0, 7) >= '2026-10') {
    months.push(date.toISOString().slice(0, 7));
    date.setUTCMonth(date.getUTCMonth() - 1);
  }
  async function exportTeam() {
    try {
      const XLSX = await import('xlsx');
      const rows = members.map(m => ({ 'الموظفة': m.name, 'الدرجة': m.scorecard.score, 'التقييم': m.scorecard.rating, 'الترتيب': m.rank?.rank, 'من': m.rank?.of, 'أول رد (ث)': m.metrics.meanSec, 'الوسيط (ث)': m.metrics.medianSec, 'النشاط (د)': m.metrics.activeMinutes, 'هدف النشاط حتى اليوم': m.targetPace, 'العملاء': m.metrics.distinctCustomers, 'تأخير الرد (د)': m.metrics.replyDelayMinutes, 'تأخير البداية (د)': m.metrics.lateStartMinutes, 'التنبيهات': m.flags.map(f => f.label).join('، '), ...Object.fromEntries(m.weekly.map(w => ['نشاط ' + w.startYmd, w.activeMinutes])) }));
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'الفريق');
      XLSX.writeFile(book, 'team-' + cycle + '.xlsx');
    } catch { setError('تعذر تصدير الملف'); }
  }
  return <div dir="rtl" className="space-y-4 text-text">
    <PageHeader title={team ? 'نظرة الفريق' : 'أدائي'} actions={team && <Button disabled={busy || !members.length} onClick={exportTeam}>تصدير Excel</Button>} />
    <FilterBar><label className="space-x-2">الدورة <select aria-label="الدورة" className="rounded border border-border bg-surface p-2" value={cycle} onChange={e => setCycle(e.target.value)}>{months.map(m => <option key={m}>{m}</option>)}</select></label></FilterBar>
    <StateViews error={error} />
    {busy && <p role="status">جاري التحميل…</p>}
    {own && <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard label="متوسط أول رد (ثواني)" value={fmt(own.metrics.meanSec) + ' / ' + own.replyTargetSec} helpTooltip="الهدف ثابت للفريق كله" />
        <StatCard label="الوسيط التقريبي (ثواني)" value={fmt(own.metrics.medianSec)} />
        <StatCard label="النشاط / هدف الأيام المكتملة (دقائق)" value={fmt(own.metrics.activeMinutes) + ' / ' + fmt(own.targetPace)} />
        <StatCard label="عملاء مختلفون" value={fmt(own.metrics.distinctCustomers) + (own.metrics.customersCapped ? ' +' : '')} />
        <StatCard label="تأخير الرد (دقائق)" value={fmt(own.metrics.replyDelayMinutes)} />
        <StatCard label="تأخير بداية الشيفت (دقائق)" value={fmt(own.metrics.lateStartMinutes)} />
      </div>
      <Section title={'ترتيبك: ' + (own.rank?.rank ?? '—') + ' من ' + (own.rank?.of ?? '—')}>
        <p>درجتك: {fmt(own.scorecard.score)} · {own.scorecard.rating}</p>
        <p>متوسط الفريق — أول رد: {fmt(own.teamAverage.meanSec)} ثانية · النشاط: {fmt(own.teamAverage.activeMinutes)} دقيقة · العملاء: {fmt(own.teamAverage.distinctCustomers)}</p>
        <p className="text-sm text-text-muted">الترتيب بين الفريق كله حسب الدرجة المتاحة، والتعادل يشترك في نفس المركز. المتوسط حسابي لكل الموظفات، وأول رد يستبعد من ليس لديها رد محسوب.</p>
      </Section>
      <PerformanceDetails data={own} />
      {can(user, 'kpi.statement') && <Link className="underline" href={'/dashboard/kpi/statement?cycle=' + cycle}>كشف المؤشرات والمرتب</Link>}
    </>}
    {team && <Section title="الفريق والأداء"><DataTable data={members} loading={busy} rowKey={m => m.uid} rowClassName={() => 'cursor-pointer'} onRowClick={m => router.push('/dashboard/users/' + encodeURIComponent(m.uid) + '/edit?kpiCycle=' + cycle)} columns={[
      { header: 'الموظفة', cell: m => <Link className="underline" href={'/dashboard/users/' + encodeURIComponent(m.uid) + '/edit?kpiCycle=' + cycle}>{m.name} — الملف والتفاصيل</Link> },
      { header: 'الدرجة', cell: m => fmt(m.scorecard.score) },
      { header: 'التقييم', cell: m => <StatusBadge label={m.scorecard.rating} variant={m.scorecard.score === null ? 'default' : m.scorecard.score < 60 ? 'warning' : 'success'} /> },
      { header: 'الترتيب', cell: m => m.rank?.rank ?? '—' },
      { header: 'أول رد / الوسيط (ث)', cell: m => fmt(m.metrics.meanSec) + ' / ' + fmt(m.metrics.medianSec) },
      { header: 'نشاط / هدف الأيام المكتملة (د)', cell: m => fmt(m.metrics.activeMinutes) + ' / ' + fmt(m.targetPace) },
      { header: 'العملاء', cell: m => m.metrics.distinctCustomers },
      { header: 'تأخير الرد / البداية (د)', cell: m => fmt(m.metrics.replyDelayMinutes) + ' / ' + fmt(m.metrics.lateStartMinutes) },
      { header: 'النشاط أسبوعيًا', cell: m => <TrendSparkline values={m.weekly.map(w => w.activeMinutes)} label="النشاط الأسبوعي" /> },
      { header: 'تنبيهات', cell: m => <div className="flex flex-wrap gap-1">{m.flags.map(f => <StatusBadge key={f.label} {...f} />)}</div> }
    ]} /></Section>}
  </div>;
}
