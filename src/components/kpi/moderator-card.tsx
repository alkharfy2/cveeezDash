'use client';
import { memo } from 'react';
import Link from 'next/link';
import type { TeamMember } from '@/lib/kpi/performance';
import { fmtNumber, fmtMoney, fmtDuration, StatusBadge } from '@/components/ds';
import { ProvenanceLabel } from './provenance-label';
export const ModeratorCard = memo(function ModeratorCard({ member, cycle }: { member: TeamMember; cycle: string }) {
  const score = member.scorecard.score;
  const collected = member.scorecard.rows.find(row => row.id === 1)?.value;
  const weeks = member.weekly.slice(0, 5);
  const max = Math.max(1, ...weeks.map(week => week.activeMinutes));
  return <article className="relative flex flex-col items-center overflow-hidden rounded-2xl border border-border bg-surface p-5 shadow-sm transition-shadow hover:shadow-md">
    {member.rank && <span className="absolute top-0 end-0 rounded-es-xl bg-yellow-100 text-yellow-800 px-3 py-1 text-xs font-bold">#{fmtNumber(member.rank.rank)}</span>}
    <div className="relative mt-2 h-20 w-20">
      <svg className="absolute inset-0 h-full w-full -rotate-90 text-violet-500" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="16" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.15" /><circle cx="18" cy="18" r="16" fill="none" stroke="currentColor" strokeWidth="2.5" pathLength="100" strokeDasharray={Math.max(0, Math.min(100, score ?? 0)) + ' 100'} strokeLinecap="round" /></svg>
      <div className="m-2 flex h-16 w-16 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800 text-xl font-bold">{member.name.split(' ').filter(Boolean).slice(0, 2).map(name => name[0]).join('')}</div>
      <span title="حالة الاتصال غير متاحة" className="absolute bottom-2 end-2 h-3.5 w-3.5 rounded-full border-2 border-surface bg-slate-400" />
    </div>
    <h3 className="mt-3 text-lg font-bold"><Link href={'/dashboard/users/' + encodeURIComponent(member.uid) + '/edit?kpiCycle=' + cycle}>{member.name}</Link></h3>
    <p className="my-2 text-sm font-bold">{score === null ? '—' : fmtNumber(score) + '%'}</p>
    <StatusBadge label={member.scorecard.rating} variant={score === null ? 'default' : score < 60 ? 'warning' : 'success'} />
    <div className="mt-5 grid w-full grid-cols-3 gap-2 border-t border-border pt-4 text-center">
      {([{ label: 'أول رد', value: member.metrics.meanSec === null ? '—' : fmtDuration(member.metrics.meanSec), row: member.scorecard.rows[5] }, { label: 'دقايق نشطة', value: fmtNumber(member.metrics.activeMinutes), row: member.scorecard.rows[6] }, { label: 'محصّل', value: collected == null ? '—' : fmtMoney(collected), row: member.scorecard.rows[0] }]).map(({ label, value, row }) => <div key={label}><p className="mb-1 text-[10px] text-text-muted">{label}</p><bdi className="text-sm font-bold">{value}</bdi><ProvenanceLabel {...row} /></div>)}
    </div>
    <div role="img" aria-label="النشاط في أسابيع الدورة" className="mt-5 flex h-8 w-full items-end justify-between gap-2 px-3">
      {Array.from({ length: 5 }, (_, index) => { const week = weeks[index]; return <span key={index} title={week ? week.startYmd + ': ' + fmtNumber(week.activeMinutes) + ' د' : 'لا توجد بيانات'} className="w-5 rounded-sm bg-violet-500" style={{ height: week ? Math.max(2, week.activeMinutes / max * 100) + '%' : '0%' }} />; })}
    </div>
    <div className="mt-3 flex flex-wrap gap-1">{member.flags.map(flag => <StatusBadge key={flag.label} {...flag} />)}</div>
  </article>;
});
