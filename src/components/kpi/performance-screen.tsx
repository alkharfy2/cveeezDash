'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { apiFetch } from '@/lib/api-client';
import { cycleKeyFor } from '@/lib/kpi/cycle';
import type { PrivatePerformance, TeamMember } from '@/lib/kpi/performance';
import { PageHeader, FilterBar, Section, StatCard, DataTable, StatusBadge, TrendSparkline, StateViews, fmtNumber, fmtMoney } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { PerformanceDetails } from './performance-details';
import { ProvenanceLabel } from './provenance-label';

import { ModeratorCard } from './moderator-card';
import { PeriodComparison } from './period-comparison';
import { Users, Clock, Activity, Wallet, LayoutGrid, List, Star } from 'lucide-react';
const fmt = (value: number | null) => value === null ? '—' : fmtNumber(value);
const comparison = (value: number | null, average: number | null, isInverse = false) => value === null || average === null || average === 0 ? undefined : { value: Math.round((value - average) / average * 100), label: 'مقارنة بمتوسط الفريق', isInverse };
type TeamReport = { cycle: string; moderators: TeamMember[]; replyTargetSec: number };
export function PerformanceScreen({ team = false }: { team?: boolean }) {
  const { user } = useUser();
  const router = useRouter();
  const allowed = can(user, team ? 'kpi.viewTeam' : 'kpi.viewOwn');
  const [view, setView] = useState<'grid' | 'table'>('grid');
  const [cycle, setCycle] = useState(() => cycleKeyFor(Date.now()));
  const [data, setData] = useState<PrivatePerformance | TeamReport | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const members = useMemo(() => data && 'moderators' in data ? data.moderators : [], [data]);
  const cards = useMemo(() => members.map(member => <ModeratorCard key={member.uid} member={member} cycle={cycle} />), [members, cycle]);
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
  return <div data-ds-redesign dir="rtl" className="space-y-4 text-text">
    <PageHeader title={team ? 'نظرة الفريق' : 'أدائي'} actions={team && <Button disabled={busy || !members.length} onClick={exportTeam}>تصدير Excel</Button>} />
    <FilterBar><label className="space-x-2">الدورة <select aria-label="الدورة" className="rounded border border-border bg-surface p-2" value={cycle} onChange={e => setCycle(e.target.value)}>{months.map(m => <option key={m}>{m}</option>)}</select></label></FilterBar>
    <StateViews error={error} />
    {busy && <p role="status">جاري التحميل…</p>}
    {own && <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard variant="violet" icon={<Clock className="h-5 w-5" />} delta={comparison(own.metrics.meanSec, own.teamAverage.meanSec, true)} label="متوسط أول رد (ثواني)" value={<>{fmt(own.metrics.meanSec) + ' / ' + fmtNumber(own.replyTargetSec)}<ProvenanceLabel {...own.scorecard.rows[5]} /></>} helpTooltip="الهدف ثابت للفريق كله" />
        <StatCard variant="orange" icon={<Clock className="h-5 w-5" />} delta={comparison(own.metrics.medianSec, own.teamAverage.medianSec, true)} label="الوسيط التقريبي (ثواني)" value={fmt(own.metrics.medianSec)} />
        <StatCard variant="emerald" icon={<Activity className="h-5 w-5" />} delta={comparison(own.metrics.activeMinutes, own.teamAverage.activeMinutes, false)} label="النشاط / هدف الأيام المكتملة (دقائق)" value={fmt(own.metrics.activeMinutes) + ' / ' + fmt(own.targetPace)} />
        <StatCard variant="yellow" icon={<Clock className="h-5 w-5" />} delta={comparison(own.metrics.distinctCustomers, own.teamAverage.distinctCustomers, false)} label="عملاء مختلفون" value={fmt(own.metrics.distinctCustomers) + (own.metrics.customersCapped ? ' +' : '')} />
        <StatCard variant="orange" icon={<Clock className="h-5 w-5" />} delta={comparison(own.metrics.replyDelayMinutes, own.teamAverage.replyDelayMinutes, true)} label="تأخير الرد (دقائق)" value={fmt(own.metrics.replyDelayMinutes)} />
        <StatCard variant="yellow" icon={<Clock className="h-5 w-5" />} delta={comparison(own.metrics.lateStartMinutes, own.teamAverage.lateStartMinutes, true)} label="تأخير بداية الشيفت (دقائق)" value={fmt(own.metrics.lateStartMinutes)} />
      </div>
      <Section className={own.rank && own.rank.rank <= 3 ? 'rounded-2xl border-yellow-300 bg-yellow-50 dark:bg-yellow-900/10 p-6 shadow-sm' : 'rounded-2xl p-6'} title={'ترتيبك: ' + (own.rank ? fmtNumber(own.rank.rank) : '—') + ' من ' + (own.rank ? fmtNumber(own.rank.of) : '—')}>
        <Star className="h-8 w-8 text-yellow-500" aria-hidden="true" /><p>درجتك: {fmt(own.scorecard.score)} · {own.scorecard.rating}</p>
        <p>متوسط الفريق — أول رد: {fmt(own.teamAverage.meanSec)} ثانية · النشاط: {fmt(own.teamAverage.activeMinutes)} دقيقة · العملاء: {fmt(own.teamAverage.distinctCustomers)}</p>
        <p className="text-sm text-text-muted">الترتيب بين الفريق كله حسب الدرجة المتاحة، والتعادل يشترك في نفس المركز. المتوسط حسابي لكل الموظفات، وأول رد يستبعد من ليس لديها رد محسوب.</p>
      </Section>
      <PerformanceDetails data={own} format={fmt} />
      {can(user, 'kpi.statement') && <Link className="underline" href={'/dashboard/kpi/statement?cycle=' + cycle}>كشف المؤشرات والمرتب</Link>}
    </>}
    {team && <>
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard variant="violet" icon={<Users className="h-5 w-5" />} label="إجمالي الفريق" value={fmtNumber(members.length)} />
        <StatCard variant="emerald" icon={<Activity className="h-5 w-5" />} label="الدقائق النشطة" value={fmtNumber(members.reduce((total, member) => total + member.metrics.activeMinutes, 0))} />
        <StatCard variant="orange" icon={<Star className="h-5 w-5" />} label="متوسط التقييم" value={fmt(members.some(member => member.scorecard.score !== null) ? members.reduce((total, member) => total + (member.scorecard.score ?? 0), 0) / members.filter(member => member.scorecard.score !== null).length : null)} />
        <StatCard variant="yellow" icon={<Wallet className="h-5 w-5" />} label="إجمالي التحصيل" value={members.some(member => member.scorecard.rows.find(row => row.id === 1)?.value != null) ? fmtMoney(members.reduce((total, member) => total + (member.scorecard.rows.find(row => row.id === 1)?.value ?? 0), 0)) : '—'} />
      </div>
      <div role="group" aria-label="طريقة عرض الفريق" className="flex gap-1 w-fit rounded-xl border border-border bg-surface p-1">
        <Button aria-label="عرض البطاقات" aria-pressed={view === 'grid'} variant={view === 'grid' ? 'default' : 'outline'} onClick={() => setView('grid')}><LayoutGrid className="h-4 w-4" /></Button>
        <Button aria-label="عرض الجدول" aria-pressed={view === 'table'} variant={view === 'table' ? 'default' : 'outline'} onClick={() => setView('table')}><List className="h-4 w-4" /></Button>
      </div>
      {view === 'grid' ? <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 md:gap-6">{cards}{!busy && !members.length && <p>لا توجد بيانات</p>}</div> : <Section title="الفريق والأداء"><DataTable data={members} mobileCardFallback={member => <ModeratorCard member={member} cycle={cycle} />} loading={busy} rowKey={m => m.uid} rowClassName={() => 'cursor-pointer'} onRowClick={m => router.push('/dashboard/users/' + encodeURIComponent(m.uid) + '/edit?kpiCycle=' + cycle)} columns={[
      { header: 'الموظفة', cell: m => <Link className="underline" href={'/dashboard/users/' + encodeURIComponent(m.uid) + '/edit?kpiCycle=' + cycle}>{m.name} — الملف والتفاصيل</Link> },
      { header: 'الدرجة', cell: m => fmt(m.scorecard.score) },
      { header: 'التقييم', cell: m => <StatusBadge label={m.scorecard.rating} variant={m.scorecard.score === null ? 'default' : m.scorecard.score < 60 ? 'warning' : 'success'} /> },
      { header: 'الترتيب', cell: m => m.rank ? fmtNumber(m.rank.rank) : '—' },
      { header: 'أول رد / الوسيط (ث)', cell: m => <>{fmt(m.metrics.meanSec) + ' / ' + fmt(m.metrics.medianSec)}<ProvenanceLabel {...m.scorecard.rows[5]} /></> },
      { header: 'المؤشرات', cell: m => <div className="space-y-1">{m.scorecard.rows.map(row => <p key={row.id} className="whitespace-nowrap text-sm">{row.name}: {row.value === null ? '—' : row.id === 1 ? fmtMoney(row.value) : [8, 9, 13].includes(row.id) ? fmtNumber(row.value * 100, 1) + '%' : fmtNumber(row.value)}<ProvenanceLabel {...row} /></p>)}</div> },
      { header: 'نشاط / هدف الأيام المكتملة (د)', cell: m => fmt(m.metrics.activeMinutes) + ' / ' + fmt(m.targetPace) },
      { header: 'العملاء', cell: m => fmtNumber(m.metrics.distinctCustomers) },
      { header: 'تأخير الرد / البداية (د)', cell: m => fmt(m.metrics.replyDelayMinutes) + ' / ' + fmt(m.metrics.lateStartMinutes) },
      { header: 'النشاط أسبوعيًا', cell: m => <TrendSparkline values={m.weekly.map(w => w.activeMinutes)} label="النشاط الأسبوعي" /> },
      { header: 'تنبيهات', cell: m => <div className="flex flex-wrap gap-1">{m.flags.map(f => <StatusBadge key={f.label} {...f} />)}</div> }
    ]} /></Section>}
      <PeriodComparison members={members} loading={busy} /></>}
  </div>;
}
