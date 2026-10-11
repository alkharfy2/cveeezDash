'use client';
import { useState, type ReactNode } from 'react';
import type { PeriodKey, PeriodMetrics, TeamMember } from '@/lib/kpi/performance';
import { Section, DataTable, fmtNumber, fmtMoney, fmtDuration } from '@/components/ds';
import { Button } from '@/components/ui/button';

// ق14 «التطور أسبوع بأسبوع» — each moderator against herself, so a slow week shows before the cycle closes.
const MODES = {
  week: { label: 'آخر 7 أيام مقابل اللي قبلها', now: 'last7', before: 'prev7' },
  day: { label: 'امبارح مقابل نفس اليوم الأسبوع اللي فات', now: 'yesterday', before: 'lastWeekDay' },
} as const satisfies Record<string, { label: string; now: PeriodKey; before: PeriodKey }>;
type Mode = keyof typeof MODES;

function Delta({ now, before, lowerIsBetter = false }: { now: number | null; before: number | null; lowerIsBetter?: boolean }) {
  if (now === null || before === null || (now === 0 && before === 0)) return null;
  const diff = now - before;
  if (Math.abs(diff) < 1e-9) return <span className="text-xs text-text-muted">=</span>;
  const better = lowerIsBetter ? diff < 0 : diff > 0;
  const pct = before === 0 ? null : Math.round(Math.abs(diff) / before * 100);
  const text = pct === null ? 'جديد' : pct > 999 ? '>999%' : fmtNumber(pct) + '%';
  return <span dir="ltr" className={'whitespace-nowrap text-xs font-semibold ' + (better ? 'text-success' : 'text-danger')} title={better ? 'أحسن' : 'أسوأ'}>
    {(diff > 0 ? '▲ ' : '▼ ') + text}
  </span>;
}
/** Big = the recent period, small = the one before. No % when the older period is only partly measured. */
function Pair({ now, before, render, lowerIsBetter, compare }: { now: number | null; before: number | null; render: (v: number) => ReactNode; lowerIsBetter?: boolean; compare: boolean }) {
  return <div className="flex flex-col items-start gap-0.5 whitespace-nowrap">
    <span className="font-semibold">{now === null ? '—' : render(now)}</span>
    <span className="flex items-center gap-1.5 text-xs text-text-muted">{before === null ? '—' : render(before)} {compare && <Delta now={now} before={before} lowerIsBetter={lowerIsBetter} />}</span>
  </div>;
}
// «السبت 10 أكتوبر» — Arabic names, Western digits, no ambiguous 10/4.
const dayName = (ymd: string, weekday: boolean) => new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', day: 'numeric', month: 'long', ...(weekday ? { weekday: 'long' as const } : {}) }).format(new Date(ymd + 'T00:00:00Z'));
function range(p: PeriodMetrics) {
  const last = new Date(p.toYmdExclusive + 'T00:00:00Z');
  last.setUTCDate(last.getUTCDate() - 1);
  const lastYmd = last.toISOString().slice(0, 10);
  return lastYmd === p.fromYmd ? dayName(p.fromYmd, true) : dayName(p.fromYmd, false) + ' — ' + dayName(lastYmd, false);
}

export function PeriodComparison({ members, loading }: { members: TeamMember[]; loading?: boolean }) {
  const [mode, setMode] = useState<Mode>('week');
  const { now, before } = MODES[mode];
  const rows = members.filter(m => m.periods);
  const sample = rows[0]?.periods;
  const compare = !!sample?.[before].complete;
  const pair = (m: TeamMember, key: 'collected' | 'distinctCustomers' | 'medianSec' | 'activeMinutes' | 'replyDelayMinutes' | 'lateStartMinutes' | 'unanswered', render: (v: number) => ReactNode, lowerIsBetter = false) =>
    <Pair now={m.periods[now][key]} before={m.periods[before][key]} render={render} lowerIsBetter={lowerIsBetter} compare={compare} />;
  const minutes = (v: number) => fmtNumber(Math.round(v));
  return <Section title="مقارنة الفترات">
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div role="group" aria-label="الفترة" className="flex w-fit flex-wrap gap-1 rounded-xl border border-border bg-surface p-1">
        {(Object.keys(MODES) as Mode[]).map(key => <Button key={key} size="sm" aria-pressed={mode === key} variant={mode === key ? 'default' : 'outline'} onClick={() => setMode(key)}>{MODES[key].label}</Button>)}
      </div>
      {sample && <p className="text-xs text-text-muted">
        الرقم الكبير: {range(sample[now])} · الصغير: {range(sample[before])}. النهارده مش داخل عشان اليوم لسه ماخلصش.
        {!compare && ' الفترة القديمة فيها أيام قبل بداية القياس، فمفيش نسب تغيير لحد ما تكمل.'}
      </p>}
    </div>
    <DataTable data={rows} loading={loading} rowKey={m => m.uid} columns={[
      { header: 'الموظفة', cell: m => <span className="font-semibold">{m.name}</span> },
      { header: 'التحصيل', cell: m => pair(m, 'collected', v => fmtMoney(v)) },
      { header: 'عملاء مختلفين', cell: m => pair(m, 'distinctCustomers', v => fmtNumber(v)) },
      { header: 'وسيط أول رد', cell: m => pair(m, 'medianSec', v => fmtDuration(v), true) },
      { header: 'دقايق النشاط', cell: m => pair(m, 'activeMinutes', minutes) },
      { header: 'تأخير الرد (د)', cell: m => pair(m, 'replyDelayMinutes', minutes, true) },
      { header: 'تأخير البداية (د)', cell: m => pair(m, 'lateStartMinutes', minutes, true) },
      { header: 'بدون رد', cell: m => pair(m, 'unanswered', v => fmtNumber(v), true) },
    ]} />
    {!loading && !rows.length && <p className="text-sm text-text-muted">مفيش بيانات فترات للدورة دي.</p>}
  </Section>;
}
