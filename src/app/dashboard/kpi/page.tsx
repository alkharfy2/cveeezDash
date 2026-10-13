'use client';
import { Unauthorized } from '@/components/ds/unauthorized';
import { can } from '@/lib/access/capabilities';
import { PageHeader, Section, FilterBar, DataTable, fmtNumber, fmtDuration } from '@/components/ds';
import { EmptyState as GridEmptyState, StateViews } from '@/components/ds';
import { Inbox as GridInbox } from 'lucide-react';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { cycleKeyFor, ASSIGNMENT_LOG_SINCE } from '@/lib/kpi/cycle';
import type { CycleMetrics } from '@/lib/kpi/aggregate';
import type { ReplyEvent, TeamCounters } from '@/lib/kpi/server/processor';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';

type Report = {
  moderators: CycleMetrics[];
  team: CycleMetrics;
  events: ReplyEvent[];
  teamCounters: TeamCounters;
};
export default function KpiPage() {
  const { user } = useUser();
  const [cycle, setCycle] = useState(() => cycleKeyFor(Date.now()));
  const [data, setData] = useState<Report | null>(null);
  const [detail, setDetail] = useState<CycleMetrics | null>(null);
  const [events, setEvents] = useState<ReplyEvent[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // A boolean, not the user object: a profile snapshot must not refetch the whole cycle.
  const canViewTeam = can(user, 'kpi.viewTeam');
  useEffect(
    () => {
      if (!canViewTeam) {
        return;
      }
      let live = true;
      setData(null);
      setDetail(null);
      setError('');
      setBusy(true);
      apiFetch('/api/kpi/cycle?cycle=' + cycle).then(async (r) => {
        if (!r.ok) {
          throw new Error('تعذر تحميل المؤشرات');
        }
        const v = await r.json();
        if (live) {
          setData(v);
        }
      }).catch(e => {
        if (live) {
          setError(e.message);
        }
      }).finally(() => {
        if (live) {
          setBusy(false);
        }
      });
      return () => {
        live = false;
      };
    },
    [cycle, canViewTeam]
  );
  useEffect(
    () => {
      if (!detail) {
        return;
      }
      let live = true;
      setEvents([]);
      apiFetch('/api/kpi/cycle?cycle=' + cycle + '&uid=' + encodeURIComponent(detail.uid)).then(async (r) => {
        if (!r.ok) {
          throw new Error('تعذر تحميل التفاصيل');
        }
        const v = await r.json();
        if (live) {
          setEvents(v.events);
        }
      }).catch(e => {
        if (live) {
          setError(e.message);
        }
      });
      return () => {
        live = false;
      };
    },
    [cycle, detail]
  );
  if (!user) {
    return null;
  }
  if (!can(user, 'kpi.viewTeam')) {
    return <Unauthorized />;
  }
  const months: string[] = [];
  const date = new Date(cycleKeyFor(Date.now()) + '-01T00:00:00Z');
  while (date.toISOString().slice(0, 7) >= '2026-10') {
    months.push(date.toISOString().slice(0, 7));
    date.setUTCMonth(date.getUTCMonth() - 1);
  }
  const fmt = (n: number | null) => n === null ? '—' : fmtNumber(n);
  // Durations as m:ss — easier to read than raw seconds.
  const fmtDur = (sec: number | null) => sec === null ? '—' : fmtDuration(sec);
  return (<div data-ds-redesign dir="rtl" className="space-y-4 text-text tabular-nums">
    <PageHeader title="مؤشرات الفريق والأداء" actions={<Link href="/dashboard/kpi/statement" className="underline">كشف المؤشرات والمرتب</Link>} />
    <FilterBar>
    <Select value={cycle} onValueChange={setCycle}>
      <SelectTrigger className="w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {months.map(m => <SelectItem key={m} value={m}>
          {m}
        </SelectItem>)}
      </SelectContent>
    </Select>
    </FilterBar>
    <p className="text-sm text-text-muted">
      الأوقات بالدقايق والثواني. الوسيط تقريبي، وأي رد أبطأ من 10 دقايق بيتحسب فيه 10:00.
      الدقايق النشطة دلوقتي من الردود بس (10 دقايق بعد كل رد جوه الشيفت). دقايق «الداش مفتوح» بتتسجل
      من 8 أكتوبر وهتتضاف في المرحلة 6.
    </p>

    <StateViews error={error} />
    <Section title="مؤشرات الدورة">
      <DataTable loading={busy} emptyState={<GridEmptyState icon={GridInbox} title="لا توجد بيانات" description="البيانات المطابقة تظهر هنا." />} rowKey={m => m.uid} data={data ? [...data.moderators, data.team] : []} columns={[
        { header: 'الموظفة', cell: m => m.name },
        { header: 'متوسط أول رد (د:ث)', cell: m => <bdi>{fmtDur(m.meanSec)}</bdi> },
        { header: 'الوسيط (د:ث)', cell: m => <bdi>{fmtDur(m.medianSec)}</bdi> },
        { header: 'ردود محسوبة', cell: m => fmtNumber(m.countedEpisodes) },
        { header: 'ردود «لحظة»', cell: m => fmtNumber(m.uid === 'team' ? data!.teamCounters.placeholders : m.placeholders) },
        { header: `بدون رد (من يوم تشغيل سجل التعيين: ${ASSIGNMENT_LOG_SINCE})`, cell: m => fmtNumber(m.uid === 'team' ? data!.teamCounters.unanswered : m.unanswered) },
        { header: 'AI خارج الشيفت', cell: m => fmtNumber(m.uid === 'team' ? data!.teamCounters.aiFirstExcluded : m.aiFirstExcluded) },
        { header: 'تم الرد', cell: m => m.uid === 'team' ? fmtNumber(data!.teamCounters.answered) : '—' },
        { header: 'رد غير منسوب', cell: m => m.uid === 'team' ? fmtNumber(data!.teamCounters.unattributed) : '—' },
        { header: 'دقائق تأخير الرد', cell: m => fmt(m.replyDelayMinutes) },
        { header: 'رسائل بشرية', cell: m => fmtNumber(m.humanMessages) },
        { header: 'عملاء مختلفون', cell: m => <>{fmtNumber(m.distinctCustomers)}{m.customersCapped ? ' +' : ''}</> },
        { header: 'دقائق نشطة', cell: m => fmt(m.activeMinutes) },
        { header: '', cell: m => m.uid !== 'team' && <Button variant="outline" onClick={() => setDetail(m)}>تفاصيل
                  </Button> },
      ]} />
    </Section>
    <Sheet
      open={!!detail}
      onOpenChange={open => {
        if (!open) {
          setDetail(null);
        }
      }}>
      <SheetContent className="overflow-y-auto" dir="rtl">
        <SheetHeader>
          <SheetTitle>
            {detail?.name} — تفاصيل الردود
          </SheetTitle>
        </SheetHeader>
        {events.map(e => <div key={e.collection + e.conversationId + e.startMs} className="border-b py-3">
          <p>
            {[
              e.ymd,
              e.brand,
              e.unanswered ? 'بدون رد' : `انتظار ${fmtDur(e.waitSec ?? null)}`,
              e.excluded === 'unattributed' ? 'رد غير منسوب' : e.excluded ? 'مستبعد (الـ AI رد الأول برا الشيفت)' : '',
            ].filter(Boolean).join(' · ')}
          </p>
          <Link
            className="underline"
            href={'/dashboard/whatsapp?conversation=' + encodeURIComponent(e.conversationId)
              + '&channel=' + encodeURIComponent(e.channel)}
          >
            المحادثة
          </Link>
        </div>)}
      </SheetContent>
    </Sheet>
  </div>);
}

