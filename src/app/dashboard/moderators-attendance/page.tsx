'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { collection, getDocs, query, where, Timestamp, doc, getDoc } from 'firebase/firestore';
import { useFirestore, useUser } from '@/firebase';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { CalendarRange, Download, Users } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  computeDailyAttendance,
  eachDayInRange,
  type ActivityRow,
  type DailyAttendance,
} from '@/lib/attendance-compute';
import {
  DEFAULT_SHIFT_CONFIG,
  SHIFT_LABELS_AR,
  type ShiftConfig,
  type WeekSchedule,
} from '@/lib/shift-types';

type RangePreset = 'today' | 'yesterday' | 'last_7' | 'last_30' | 'custom';

interface ModeratorInfo {
  uid: string;
  name: string;
  email: string;
  role: string;
  shiftSchedule?: WeekSchedule;
}

interface AggregatedRow {
  uid: string;
  name: string;
  scheduledMinutes: number;
  activeMinutes: number;
  adherencePercent: number;
  repliesSent: number;
  conversationsOpened: number;
  aiObserved: number;
  daysWithActivity: number;
}

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function formatMinutes(m: number): string {
  if (m <= 0) return '—';
  if (m < 60) return `${m} د`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r > 0 ? `${h}س ${r}د` : `${h}س`;
}

function adherenceColor(p: number): string {
  if (p >= 85) return 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300';
  if (p >= 60) return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300';
  return 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300';
}

export default function ModeratorsAttendancePage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const [preset, setPreset] = useState<RangePreset>('last_7');
  const [customStart, setCustomStart] = useState<string>(ymd(new Date(Date.now() - 7 * 86400_000)));
  const [customEnd, setCustomEnd] = useState<string>(ymd(new Date()));
  const [loading, setLoading] = useState(true);
  const [moderators, setModerators] = useState<ModeratorInfo[]>([]);
  const [activities, setActivities] = useState<ActivityRow[]>([]);
  const [config, setConfig] = useState<ShiftConfig>(DEFAULT_SHIFT_CONFIG);

  const hasAccess = user?.role === 'admin' || user?.role === 'team_leader' || user?.role === 'moderator_manager';

  useEffect(() => {
    if (user && !hasAccess) router.push('/dashboard');
  }, [user, hasAccess, router]);

  const { startDate, endDate } = useMemo(() => {
    const today = startOfDay(new Date());
    switch (preset) {
      case 'today':
        return { startDate: today, endDate: today };
      case 'yesterday': {
        const y = new Date(today); y.setDate(y.getDate() - 1);
        return { startDate: y, endDate: y };
      }
      case 'last_7': {
        const s = new Date(today); s.setDate(s.getDate() - 6);
        return { startDate: s, endDate: today };
      }
      case 'last_30': {
        const s = new Date(today); s.setDate(s.getDate() - 29);
        return { startDate: s, endDate: today };
      }
      case 'custom':
        return {
          startDate: startOfDay(new Date(customStart)),
          endDate: startOfDay(new Date(customEnd)),
        };
    }
  }, [preset, customStart, customEnd]);

  // Load shift config + moderators once
  useEffect(() => {
    if (!hasAccess || !firestore) return;
    (async () => {
      try {
        const cfgSnap = await getDoc(doc(firestore, 'shift_settings', 'config'));
        if (cfgSnap.exists()) {
          setConfig({ ...DEFAULT_SHIFT_CONFIG, ...(cfgSnap.data() as Partial<ShiftConfig>) });
        }
        const userSnap = await getDocs(query(
          collection(firestore, 'users'),
          where('isActive', '==', true),
        ));
        const list: ModeratorInfo[] = [];
        userSnap.forEach((d) => {
          const data = d.data() as { uid?: string; name?: string; email?: string; role?: string; shiftSchedule?: WeekSchedule };
          if (data.role === 'moderator' || data.role === 'team_leader' || data.role === 'moderator_manager') {
            list.push({
              uid: data.uid || d.id,
              name: data.name || data.email || 'مشرف',
              email: data.email || '',
              role: data.role || 'moderator',
              shiftSchedule: data.shiftSchedule,
            });
          }
        });
        setModerators(list);
      } catch (err) {
        console.error('[attendance] load setup failed', err);
      }
    })();
  }, [firestore, hasAccess]);

  // Load activities for the selected range
  useEffect(() => {
    if (!hasAccess || !firestore || !startDate || !endDate) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const rangeEnd = new Date(endDate);
        rangeEnd.setHours(23, 59, 59, 999);
        const snap = await getDocs(query(
          collection(firestore, 'activities'),
          where('createdAt', '>=', Timestamp.fromDate(startDate)),
          where('createdAt', '<=', Timestamp.fromDate(rangeEnd)),
          where('entityType', '==', 'conversation'),
        ));
        const rows: ActivityRow[] = [];
        snap.forEach((d) => {
          const data = d.data() as { type?: string; userId?: string; createdAt?: { toMillis?: () => number; seconds?: number }; entityType?: string };
          if (!data.userId || !data.type) return;
          const ts = data.createdAt;
          let ms = 0;
          if (ts?.toMillis) ms = ts.toMillis();
          else if (ts?.seconds) ms = ts.seconds * 1000;
          rows.push({ type: data.type, userId: data.userId, createdAtMs: ms, entityType: data.entityType });
        });
        if (!cancelled) setActivities(rows);
      } catch (err) {
        console.error('[attendance] load activities failed', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [firestore, hasAccess, startDate, endDate]);

  // Aggregate per moderator across the date range
  const aggregated: AggregatedRow[] = useMemo(() => {
    if (!startDate || !endDate) return [];
    const days = eachDayInRange(startDate, endDate);
    return moderators.map((m) => {
      let scheduledMinutes = 0;
      let activeMinutes = 0;
      let repliesSent = 0;
      let conversationsOpened = 0;
      let aiObserved = 0;
      let daysWithActivity = 0;
      for (const d of days) {
        const day: DailyAttendance = computeDailyAttendance({
          uid: m.uid,
          date: d,
          activities,
          config,
          schedule: m.shiftSchedule,
        });
        const scheduled = day.shifts.filter((s) => s.scheduled);
        scheduledMinutes += scheduled.reduce((s, x) => s + x.scheduledMinutes, 0);
        activeMinutes += scheduled.reduce((s, x) => s + x.activeMinutes, 0);
        repliesSent += day.totals.repliesSent;
        conversationsOpened += day.totals.conversationsOpened;
        aiObserved += day.totals.aiObserved;
        if (day.totals.activeMinutes > 0) daysWithActivity += 1;
      }
      const adherencePercent = scheduledMinutes > 0
        ? Math.min(100, Math.round((activeMinutes / scheduledMinutes) * 100))
        : 0;
      return {
        uid: m.uid,
        name: m.name,
        scheduledMinutes,
        activeMinutes,
        adherencePercent,
        repliesSent,
        conversationsOpened,
        aiObserved,
        daysWithActivity,
      };
    }).sort((a, b) => b.adherencePercent - a.adherencePercent);
  }, [moderators, activities, config, startDate, endDate]);

  function exportCsv() {
    const headers = ['المودريتور', 'دقايق مجدولة', 'دقايق نشاط', 'الالتزام %', 'ردود', 'محادثات', 'متابعة AI', 'أيام نشطة'];
    const rows = aggregated.map((r) => [
      r.name,
      r.scheduledMinutes,
      r.activeMinutes,
      r.adherencePercent,
      r.repliesSent,
      r.conversationsOpened,
      r.aiObserved,
      r.daysWithActivity,
    ].join(','));
    const csv = '﻿' + headers.join(',') + '\n' + rows.join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `attendance_${ymd(startDate!)}_${ymd(endDate!)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!hasAccess) return null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Users className="h-6 w-6" />
            انضباط المودريتورز
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            تقرير الالتزام بالشيفتات مبني على نشاط المودريتورز في الواتس.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Select value={preset} onValueChange={(v) => setPreset(v as RangePreset)}>
            <SelectTrigger className="w-40 h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="today">اليوم</SelectItem>
              <SelectItem value="yesterday">أمس</SelectItem>
              <SelectItem value="last_7">آخر 7 أيام</SelectItem>
              <SelectItem value="last_30">آخر 30 يوم</SelectItem>
              <SelectItem value="custom">مخصص</SelectItem>
            </SelectContent>
          </Select>
          {preset === 'custom' && (
            <>
              <Input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} className="w-40 h-9" />
              <Input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} className="w-40 h-9" />
            </>
          )}
          <Button onClick={exportCsv} size="sm" variant="outline" disabled={aggregated.length === 0}>
            <Download className="h-4 w-4 me-1" /> CSV
          </Button>
        </div>
      </div>

      <div className="text-xs text-muted-foreground flex items-center gap-1">
        <CalendarRange className="h-3 w-3" />
        من {startDate ? ymd(startDate) : '—'} إلى {endDate ? ymd(endDate) : '—'}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">ملخص الفترة</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="space-y-2">
              {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12" />)}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>المودريتور</TableHead>
                    <TableHead className="text-center">الالتزام %</TableHead>
                    <TableHead className="text-center">دقايق نشاط / مجدولة</TableHead>
                    <TableHead className="text-center">ردود</TableHead>
                    <TableHead className="text-center">محادثات مفتوحة</TableHead>
                    <TableHead className="text-center">متابعة AI</TableHead>
                    <TableHead className="text-center">أيام نشطة</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {aggregated.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center text-sm text-muted-foreground">
                        مفيش بيانات في الفترة دي.
                      </TableCell>
                    </TableRow>
                  ) : aggregated.map((r) => (
                    <TableRow key={r.uid}>
                      <TableCell className="font-medium">{r.name}</TableCell>
                      <TableCell className="text-center">
                        {r.scheduledMinutes > 0 ? (
                          <Badge className={cn('font-bold', adherenceColor(r.adherencePercent))}>
                            {r.adherencePercent}%
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">مفيش شيفت</span>
                        )}
                      </TableCell>
                      <TableCell className="text-center text-sm">
                        {formatMinutes(r.activeMinutes)} / {formatMinutes(r.scheduledMinutes)}
                      </TableCell>
                      <TableCell className="text-center">{r.repliesSent}</TableCell>
                      <TableCell className="text-center">{r.conversationsOpened}</TableCell>
                      <TableCell className="text-center">{r.aiObserved}</TableCell>
                      <TableCell className="text-center">{r.daysWithActivity}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">قراءة الالتزام</CardTitle>
        </CardHeader>
        <CardContent className="text-sm space-y-2">
          <div className="flex items-center gap-2">
            <Badge className={adherenceColor(90)}>85%+ ممتاز</Badge>
            <Badge className={adherenceColor(70)}>60-84% مقبول</Badge>
            <Badge className={adherenceColor(40)}>أقل من 60% يحتاج مراجعة</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            الالتزام = الدقايق اللي كان فيها المودريتور بيتفاعل مع الواتس داخل شيفته المجدول ÷ إجمالي دقايق شيفته. المقياس بيعتمد على أحداث الواتس فعلياً (فتح محادثة، رد، متابعة AI) مش مجرد تسجيل الدخول.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
