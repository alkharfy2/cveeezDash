'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Card, CardContent } from '@/components/ui/card';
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
import {
  Download, ChevronLeft, ChevronRight, AlertTriangle, Archive, Info,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatBusinessTime, businessYmd } from '@/lib/tz';
import { SHIFT_LABELS_AR } from '@/lib/shift-types';
import type { DayRosterRow, RangeRow, AttendanceStatus } from '@/lib/attendance-daily';

const ROLE_LABEL: Record<string, string> = {
  moderator: 'مودريتور', team_leader: 'قائد فريق', moderator_manager: 'مدير مودريتورز',
};
const STATUS_LABEL: Record<AttendanceStatus, string> = {
  present: 'حاضر', partial: 'حضور جزئي', absent: 'غايب', off: 'غير مجدول',
};
const STATUS_BADGE: Record<AttendanceStatus, string> = {
  present: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  partial: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  absent: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  off: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
};
const STATUS_ORDER: Record<AttendanceStatus, number> = { absent: 0, partial: 1, present: 2, off: 3 };

type Mode = 'day' | 'range';
type RangePreset = 'last_7' | 'last_30' | 'custom';

interface DayResponse { mode: 'day'; date: string; fromSnapshot: boolean; roster: DayRosterRow[]; summary: { scheduled: number; present: number; partial: number; absent: number; off: number }; generatedAt: number }
interface RangeResponse { mode: 'range'; from: string; to: string; rows: RangeRow[]; generatedAt: number }

function shiftYmd(ymd: string, delta: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
function formatMinutes(m: number): string {
  if (m <= 0) return '—';
  if (m < 60) return `${m} د`;
  const h = Math.floor(m / 60); const r = m % 60;
  return r > 0 ? `${h}س ${r}د` : `${h}س`;
}
function adherenceColor(p: number): string {
  if (p >= 85) return 'text-green-700 dark:text-green-400';
  if (p >= 60) return 'text-amber-700 dark:text-amber-400';
  return 'text-red-600 dark:text-red-400';
}
function effStatus(r: DayRosterRow): AttendanceStatus { return r.override?.status ?? r.status; }

export function AttendancePanel({ canOverride }: { canOverride: boolean }) {
  const today = businessYmd();
  const [mode, setMode] = useState<Mode>('day');
  const [date, setDate] = useState(today);
  const [preset, setPreset] = useState<RangePreset>('last_7');
  const [from, setFrom] = useState(shiftYmd(today, -6));
  const [to, setTo] = useState(today);

  const [day, setDay] = useState<DayResponse | null>(null);
  const [range, setRange] = useState<RangeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const { rFrom, rTo } = useMemo(() => {
    if (preset === 'last_7') return { rFrom: shiftYmd(today, -6), rTo: today };
    if (preset === 'last_30') return { rFrom: shiftYmd(today, -29), rTo: today };
    return { rFrom: from, rTo: to };
  }, [preset, from, to, today]);

  const loadDay = useCallback(async (d: string) => {
    setLoading(true); setError(null);
    try {
      const res = await apiFetch(`/api/moderators/attendance?date=${d}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDay(await res.json());
    } catch (e) {
      console.error('[attendance] day load failed', e);
      setError('تعذّر تحميل بيانات اليوم.');
    } finally { setLoading(false); }
  }, []);

  const loadRange = useCallback(async (f: string, t: string) => {
    setLoading(true); setError(null);
    try {
      const res = await apiFetch(`/api/moderators/attendance?from=${f}&to=${t}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setRange(await res.json());
    } catch (e) {
      console.error('[attendance] range load failed', e);
      setError('تعذّر تحميل بيانات الفترة.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (mode === 'day') void loadDay(date);
    else void loadRange(rFrom, rTo);
  }, [mode, date, rFrom, rTo, loadDay, loadRange]);

  const setOverride = useCallback(async (uid: string, status: string) => {
    try {
      const res = await apiFetch('/api/moderators/attendance/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, uid, status }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await loadDay(date);
    } catch (e) {
      console.error('[attendance] override failed', e);
      setError('تعذّر حفظ التعديل.');
    }
  }, [date, loadDay]);

  const sortedRoster = useMemo(() => {
    if (!day) return [];
    return [...day.roster].sort((a, b) => {
      const sa = STATUS_ORDER[effStatus(a)], sb = STATUS_ORDER[effStatus(b)];
      if (sa !== sb) return sa - sb;
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [day]);

  function exportCsv() {
    let headers: string[]; let lines: string[]; let fname: string;
    if (mode === 'day' && day) {
      headers = ['المودريتور', 'الدور', 'الحالة', 'الشيفت', 'أول ظهور', 'آخر ظهور', 'دقايق نشاط', 'الالتزام %', 'ردود', 'محادثات', 'تعديل يدوي'];
      lines = sortedRoster.map((r) => [
        r.name, ROLE_LABEL[r.role] || r.role, STATUS_LABEL[effStatus(r)],
        r.scheduledShifts.map((s) => SHIFT_LABELS_AR[s]).join(' ') || '—',
        formatBusinessTime(r.firstSeenMs), formatBusinessTime(r.lastSeenMs),
        r.activeMinutes, r.adherence, r.replies, r.conversations,
        r.override ? `${STATUS_LABEL[r.override.status]} (${r.override.byName || ''})` : '',
      ].map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','));
      fname = `attendance_${day.date}.csv`;
    } else if (range) {
      headers = ['المودريتور', 'الدور', 'أيام مجدولة', 'أيام حضور', 'أيام غياب', 'الالتزام %', 'دقايق نشاط', 'دقايق مجدولة', 'ردود', 'محادثات'];
      lines = range.rows.map((r) => [
        r.name, ROLE_LABEL[r.role] || r.role, r.daysScheduled, r.daysPresent, r.daysAbsent,
        r.adherence, r.activeMinutes, r.scheduledMinutes, r.replies, r.conversations,
      ].map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','));
      fname = `attendance_${range.from}_${range.to}.csv`;
    } else { return; }
    const csv = '﻿' + headers.join(',') + '\n' + lines.join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = fname; a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      {/* Mode + controls */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-1.5">
          {(['day', 'range'] as Mode[]).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={cn(
                'text-xs px-3 py-1.5 rounded-full border transition-colors',
                mode === m ? 'bg-primary text-primary-foreground border-primary' : 'bg-background hover:bg-muted border-input',
              )}
            >
              {m === 'day' ? 'يوم محدد' : 'فترة'}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {mode === 'day' ? (
            <div className="flex items-center gap-1">
              <Button size="icon" variant="outline" className="h-9 w-9" onClick={() => setDate((d) => shiftYmd(d, -1))} title="اليوم السابق">
                <ChevronRight className="h-4 w-4" />
              </Button>
              <Input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value || today)} className="w-40 h-9" />
              <Button size="icon" variant="outline" className="h-9 w-9" disabled={date >= today} onClick={() => setDate((d) => shiftYmd(d, 1))} title="اليوم التالي">
                <ChevronLeft className="h-4 w-4" />
              </Button>
            </div>
          ) : (
            <>
              <Select value={preset} onValueChange={(v) => setPreset(v as RangePreset)}>
                <SelectTrigger className="w-32 h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="last_7">آخر 7 أيام</SelectItem>
                  <SelectItem value="last_30">آخر 30 يوم</SelectItem>
                  <SelectItem value="custom">مخصص</SelectItem>
                </SelectContent>
              </Select>
              {preset === 'custom' && (
                <>
                  <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="w-36 h-9" />
                  <Input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} className="w-36 h-9" />
                </>
              )}
            </>
          )}
          <Button onClick={exportCsv} size="sm" variant="outline" disabled={loading}>
            <Download className="h-4 w-4 me-1" /> CSV
          </Button>
        </div>
      </div>

      {error && (
        <Card className="border-red-300 dark:border-red-900"><CardContent className="pt-4 text-sm text-red-600 dark:text-red-400">{error}</CardContent></Card>
      )}

      {/* Day summary */}
      {mode === 'day' && day && !loading && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <SummaryStat label="مجدولين" value={day.summary.scheduled} />
          <SummaryStat label="حاضرين" value={day.summary.present} tone="green" />
          <SummaryStat label="حضور جزئي" value={day.summary.partial} tone="amber" />
          <SummaryStat label="غايبين" value={day.summary.absent} tone="red" />
          <SummaryStat label="غير مجدول" value={day.summary.off} />
        </div>
      )}

      {mode === 'day' && day?.fromSnapshot && (
        <div className="text-xs text-muted-foreground flex items-center gap-1">
          <Archive className="h-3 w-3" /> بيانات مؤرشفة لهذا اليوم (لا تتغيّر بأثر رجعي).
        </div>
      )}

      {loading ? (
        <div className="space-y-2">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-11" />)}</div>
      ) : mode === 'day' ? (
        <Card><CardContent className="pt-4">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>المودريتور</TableHead>
                  <TableHead className="text-center">الحالة</TableHead>
                  <TableHead className="text-center">الشيفت</TableHead>
                  <TableHead className="text-center">أول ظهور</TableHead>
                  <TableHead className="text-center">آخر ظهور</TableHead>
                  <TableHead className="text-center">نشاط</TableHead>
                  <TableHead className="text-center">الالتزام</TableHead>
                  <TableHead className="text-center">ردود</TableHead>
                  <TableHead className="text-center">محادثات</TableHead>
                  {canOverride && <TableHead className="text-center">تعديل</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedRoster.length === 0 ? (
                  <TableRow><TableCell colSpan={canOverride ? 10 : 9} className="text-center text-sm text-muted-foreground">مفيش بيانات.</TableCell></TableRow>
                ) : sortedRoster.map((r) => {
                  const st = effStatus(r);
                  return (
                    <TableRow key={r.uid} className={cn(st === 'absent' && 'bg-red-50/50 dark:bg-red-950/20')}>
                      <TableCell className="font-medium">
                        {r.name}
                        {r.override && (
                          <span className="ms-1 inline-flex" title={`عُدّل يدوياً بواسطة ${r.override.byName || ''}`}>
                            <Info className="h-3 w-3 text-blue-500" />
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-center"><Badge className={cn('font-medium', STATUS_BADGE[st])}>{STATUS_LABEL[st]}</Badge></TableCell>
                      <TableCell className="text-center text-xs">{r.scheduledShifts.map((s) => SHIFT_LABELS_AR[s]).join(' ') || '—'}</TableCell>
                      <TableCell className="text-center tabular-nums">{formatBusinessTime(r.firstSeenMs)}</TableCell>
                      <TableCell className="text-center tabular-nums">{formatBusinessTime(r.lastSeenMs)}</TableCell>
                      <TableCell className="text-center">{formatMinutes(r.activeMinutes)}</TableCell>
                      <TableCell className={cn('text-center font-medium', r.scheduledMinutes > 0 ? adherenceColor(r.adherence) : 'text-muted-foreground')}>
                        {r.scheduledMinutes > 0 ? `${r.adherence}%` : '—'}
                      </TableCell>
                      <TableCell className="text-center">{r.replies}</TableCell>
                      <TableCell className="text-center">{r.conversations}</TableCell>
                      {canOverride && (
                        <TableCell className="text-center">
                          <Select value={r.override?.status ?? ''} onValueChange={(v) => setOverride(r.uid, v)}>
                            <SelectTrigger className="h-7 w-24 text-xs mx-auto"><SelectValue placeholder="تعيين" /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="present">حاضر</SelectItem>
                              <SelectItem value="absent">غايب</SelectItem>
                              <SelectItem value="off">إجازة/غير مجدول</SelectItem>
                              <SelectItem value="clear">إلغاء التعديل</SelectItem>
                            </SelectContent>
                          </Select>
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent></Card>
      ) : (
        <Card><CardContent className="pt-4">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>المودريتور</TableHead>
                  <TableHead className="text-center">أيام حضور</TableHead>
                  <TableHead className="text-center">أيام غياب</TableHead>
                  <TableHead className="text-center">أيام مجدولة</TableHead>
                  <TableHead className="text-center">الالتزام</TableHead>
                  <TableHead className="text-center">نشاط / مجدول</TableHead>
                  <TableHead className="text-center">ردود</TableHead>
                  <TableHead className="text-center">محادثات</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!range || range.rows.length === 0 ? (
                  <TableRow><TableCell colSpan={8} className="text-center text-sm text-muted-foreground">مفيش بيانات في الفترة دي.</TableCell></TableRow>
                ) : [...range.rows].sort((a, b) => b.daysPresent - a.daysPresent).map((r) => (
                  <TableRow key={r.uid}>
                    <TableCell className="font-medium">{r.name}</TableCell>
                    <TableCell className="text-center text-green-700 dark:text-green-400 font-medium">{r.daysPresent}</TableCell>
                    <TableCell className={cn('text-center font-medium', r.daysAbsent > 0 ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground')}>{r.daysAbsent}</TableCell>
                    <TableCell className="text-center">{r.daysScheduled}</TableCell>
                    <TableCell className={cn('text-center font-medium', r.scheduledMinutes > 0 ? adherenceColor(r.adherence) : 'text-muted-foreground')}>
                      {r.scheduledMinutes > 0 ? `${r.adherence}%` : '—'}
                    </TableCell>
                    <TableCell className="text-center text-xs">{formatMinutes(r.activeMinutes)} / {formatMinutes(r.scheduledMinutes)}</TableCell>
                    <TableCell className="text-center">{r.replies}</TableCell>
                    <TableCell className="text-center">{r.conversations}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent></Card>
      )}

      <p className="text-xs text-muted-foreground flex items-start gap-1">
        <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-amber-500" />
        <span>
          الحضور محسوب من نشاط المودريتور الفعلي على الواتس داخل شيفته بتوقيت القاهرة (مش بصمة دخول). يعني «غايب» = مفيش أي نشاط مسجّل في الشيفت — لو كان في عُطل في التسجيل ممكن يبان غياب بالغلط، عشان كده المدير يقدر يعدّل الحالة يدوياً. الأيام المكتملة بتتأرشف ومتتغيّرش بأثر رجعي.
        </span>
      </p>
    </div>
  );
}

function SummaryStat({ label, value, tone }: { label: string; value: number; tone?: 'green' | 'amber' | 'red' }) {
  const color = tone === 'green' ? 'text-green-700 dark:text-green-400'
    : tone === 'amber' ? 'text-amber-700 dark:text-amber-400'
    : tone === 'red' ? 'text-red-600 dark:text-red-400' : '';
  return (
    <Card className={cn(tone === 'red' && value > 0 && 'border-red-300 dark:border-red-900')}>
      <CardContent className="pt-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className={cn('text-2xl font-bold mt-1', color)}>{value}</div>
      </CardContent>
    </Card>
  );
}
