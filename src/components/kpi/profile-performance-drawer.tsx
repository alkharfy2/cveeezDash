'use client';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { apiFetch } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { EntityDrawer, StateViews, StatusBadge, fmtNumber } from '@/components/ds';
import type { TeamMember } from '@/lib/kpi/performance';
import { PerformanceDetails, fmtSeconds } from './performance-details';
type Tone = 'success' | 'info' | 'warning' | 'danger';
const RATING_TONE: Record<string, Tone> = { 'ممتاز': 'success', 'جيد جدًا': 'info', 'مقبول': 'warning', 'يحتاج تحسين': 'danger' };
const TEXT: Record<Tone, string> = { success: 'text-success', info: 'text-info', warning: 'text-warning', danger: 'text-danger' };
function Tile({ label, value, sub, tone, progress }: { label: string; value: string; sub?: string; tone?: Tone; progress?: number | null }) {
  return <div className="rounded-xl border border-border bg-surface p-3">
    <p className="text-xs text-text-muted">{label}</p>
    <p className={cn('mt-1 text-lg font-bold tabular-nums', tone && TEXT[tone])}><bdi>{value}</bdi></p>
    {progress != null && <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-muted">
      <div className={cn('h-full rounded-full', progress >= 100 ? 'bg-success' : 'bg-warning')} style={{ width: progress + '%' }} />
    </div>}
    {sub && <p className="mt-1 text-[11px] leading-snug text-text-muted">{sub}</p>}
  </div>;
}
function PerformanceSummary({ m }: { m: TeamMember }) {
  const { score, rating, applicableWeight } = m.scorecard;
  const tone = score === null ? undefined : RATING_TONE[rating] ?? 'info';
  const replyTarget = m.scorecard.rows[5].target;
  const pacePct = m.targetPace > 0 ? Math.min(100, Math.round(m.metrics.activeMinutes / m.targetPace * 100)) : null;
  return <>
    <section className="flex flex-wrap items-center gap-5 rounded-2xl border border-border bg-surface p-5">
      <div className="relative h-28 w-28 shrink-0">
        <svg className={cn('absolute inset-0 h-full w-full -rotate-90', tone ? TEXT[tone] : 'text-text-muted')} viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" strokeWidth="3" opacity="0.15" />
          <circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" strokeWidth="3" pathLength="100" strokeDasharray={Math.max(0, Math.min(100, score ?? 0)) + ' 100'} strokeLinecap="round" />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <bdi className="text-3xl font-bold tabular-nums">{score === null ? '—' : fmtNumber(score)}</bdi>
          <span className="text-[11px] text-text-muted">من 100</span>
        </div>
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge label={score === null ? 'لسه مفيش تقييم' : rating} variant={tone ?? 'default'} />
          {m.rank && <span className="rounded-full bg-yellow-100 px-2.5 py-0.5 text-xs font-bold text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300">
            الترتيب {fmtNumber(m.rank.rank)} من {fmtNumber(m.rank.of)}
          </span>}
        </div>
        {score !== null && applicableWeight < 100 && <p className="text-sm text-text-muted">
          الدرجة محسوبة على {fmtNumber(applicableWeight)}٪ من الأوزان — الباقي لسه مش متقاس.
        </p>}
        {m.flags.length ? <div className="flex flex-wrap gap-1.5">{m.flags.map(f => <StatusBadge key={f.label} {...f} />)}</div>
          : <p className="text-sm text-success">مفيش تنبيهات على الدورة دي.</p>}
      </div>
    </section>
    <div className="keep-grid-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
      <Tile label="متوسط أول رد" value={fmtSeconds(m.metrics.meanSec)} sub={'الهدف ' + fmtSeconds(replyTarget)}
        tone={m.metrics.meanSec === null ? undefined : m.metrics.meanSec <= replyTarget ? 'success' : 'danger'} />
      <Tile label="الوسيط (تقريبي)" value={fmtSeconds(m.metrics.medianSec)} sub="نص الردود أسرع من كده" />
      <Tile label="الدقائق النشطة" value={fmtNumber(m.metrics.activeMinutes)} sub={'المطلوب لحد النهارده ' + fmtNumber(m.targetPace)}
        tone={pacePct === null ? undefined : pacePct >= 100 ? 'success' : 'warning'} progress={pacePct} />
      <Tile label="عملاء مختلفون" value={fmtNumber(m.metrics.distinctCustomers) + (m.metrics.customersCapped ? '+' : '')} />
      <Tile label="تأخير الرد" value={fmtNumber(m.metrics.replyDelayMinutes) + ' د'} tone={m.metrics.replyDelayMinutes > 0 ? 'warning' : 'success'} />
      <Tile label="تأخير بداية الشيفت" value={fmtNumber(m.metrics.lateStartMinutes) + ' د'} tone={m.metrics.lateStartMinutes > 0 ? 'warning' : 'success'} />
    </div>
  </>;
}
export function ProfilePerformanceDrawer({ uid }: { uid: string }) {
  const cycle = useSearchParams().get('kpiCycle');
  const { user } = useUser();
  const allowed = can(user, 'kpi.viewTeam');
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<TeamMember | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setData(null);
    setError('');
    setOpen(!!cycle && allowed);
    if (!cycle || !allowed) return;
    let live = true;
    apiFetch('/api/kpi/team?cycle=' + encodeURIComponent(cycle)).then(async r => {
      if (!r.ok) throw new Error('تعذر تحميل المؤشرات');
      const report = await r.json();
      if (live) setData(report.moderators.find((m: TeamMember) => m.uid === uid) ?? null);
    }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [cycle, allowed, uid]);
  return <EntityDrawer open={open && allowed} onOpenChange={setOpen} title={'مؤشرات ' + (data?.name ?? 'الموظفة')} description={'الدورة ' + (cycle ?? '') + ' — الدرجة والمؤشرات والتطور أسبوع بأسبوع'}>
    <StateViews error={error} />
    {data ? <>
      <PerformanceSummary m={data} />
      <PerformanceDetails data={data} />
    </> : !error && <p role="status">جاري التحميل…</p>}
  </EntityDrawer>;
}
