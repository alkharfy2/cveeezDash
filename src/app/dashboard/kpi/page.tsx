'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { cycleKeyFor, ASSIGNMENT_LOG_SINCE } from '@/lib/kpi/cycle';
import type { CycleMetrics } from '@/lib/kpi/aggregate';
import type { ReplyEvent, TeamCounters } from '@/lib/kpi/server/processor';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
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
  useEffect(
    () => {
      if (user?.role !== 'admin') {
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
    [cycle, user?.role]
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
  if (user.role !== 'admin') {
    return <p dir="rtl">هذه الصفحة للمدير فقط
    </p>;
  }
  const months: string[] = [];
  const date = new Date(cycleKeyFor(Date.now()) + '-01T00:00:00Z');
  while (date.toISOString().slice(0, 7) >= '2026-10') {
    months.push(date.toISOString().slice(0, 7));
    date.setUTCMonth(date.getUTCMonth() - 1);
  }
  const fmt = (n: number | null) => n === null ? '—' : n.toFixed(1);
  // Durations as m:ss — easier to read than raw seconds.
  const fmtDur = (sec: number | null) => {
    if (sec === null) {
      return '—';
    }
    const s = Math.round(sec);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  return (<div dir="rtl" className="space-y-4">
    <Link href="/dashboard/kpi/statement" className="underline">كشف المؤشرات والمرتب</Link>
    <h1 className="text-xl font-semibold">مؤشرات الفريق والأداء
    </h1>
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
    <p className="text-sm text-muted-foreground">
      الأوقات بالدقايق والثواني. الوسيط تقريبي، وأي رد أبطأ من 10 دقايق بيتحسب فيه 10:00.
      الدقايق النشطة دلوقتي من الردود بس (10 دقايق بعد كل رد جوه الشيفت). دقايق «الداش مفتوح» بتتسجل
      من 8 أكتوبر وهتتضاف في المرحلة 6.
    </p>
    {busy && <p>جاري التحميل…
    </p>}
    {error && <p role="alert">
      {error}
    </p>}
    <Card>
      <CardContent className="p-4">
        <Table>
          <TableHeader>
            <TableRow>
              {[
                'الموظفة',
                'متوسط أول رد (د:ث)',
                'الوسيط (د:ث)',
                'ردود محسوبة',
                'ردود «لحظة»',
                `بدون رد (من يوم تشغيل سجل التعيين: ${ASSIGNMENT_LOG_SINCE})`,
                'AI خارج الشيفت',
                'تم الرد',
                'رد غير منسوب',
                'دقائق تأخير الرد',
                'رسائل بشرية',
                'عملاء مختلفون',
                'دقائق نشطة',
                ''
              ].map(h => <TableHead key={h}>
                {h}
              </TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data
              && [...data.moderators, data.team].map(m => <TableRow key={m.uid}>
                <TableCell>
                  {m.name}
                </TableCell>
                <TableCell>
                  {fmtDur(m.meanSec)}
                </TableCell>
                <TableCell>
                  {fmtDur(m.medianSec)}
                </TableCell>
                <TableCell>
                  {m.countedEpisodes}
                </TableCell>
                <TableCell>
                  {m.uid === 'team' ? data.teamCounters.placeholders : m.placeholders}
                </TableCell>
                <TableCell>
                  {m.uid === 'team' ? data.teamCounters.unanswered : m.unanswered}
                </TableCell>
                <TableCell>
                  {m.uid === 'team' ? data.teamCounters.aiFirstExcluded : m.aiFirstExcluded}
                </TableCell>
                <TableCell>
                  {m.uid === 'team' ? data.teamCounters.answered : '—'}
                </TableCell>
                <TableCell>
                  {m.uid === 'team' ? data.teamCounters.unattributed : '—'}
                </TableCell>
                <TableCell>
                  {fmt(m.replyDelayMinutes)}
                </TableCell>
                <TableCell>
                  {m.humanMessages}
                </TableCell>
                <TableCell>
                  {m.distinctCustomers}
                  {m.customersCapped ? ' +' : ''}
                </TableCell>
                <TableCell>
                  {fmt(m.activeMinutes)}
                </TableCell>
                <TableCell>
                  {m.uid !== 'team' && <Button variant="outline" onClick={() => setDetail(m)}>تفاصيل
                  </Button>}
                </TableCell>
              </TableRow>)}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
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

