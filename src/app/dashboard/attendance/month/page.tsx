'use client';

import { AttendanceNav } from '@/components/attendance/attendance-nav';

// جدول الحضور الشهري للمدير: كل موظف × كل يوم في الشهر، مع إجمالي ساعات التأخير
// والأيام المخصومة وقيمتها بالجنيه — وزر «معذور» بيشيل خصم أي يوم.
//
// كل الأرقام هنا جايّة من `/api/attendance/month`، اللي بيستخدم نفس المحرّك اللي
// بيكتب بنود المرتب. مفيش أي حسبة فلوس في الملف ده عن قصد: أي نسخة تانية من
// المعادلة معناها إن الجدول والمرتب هيختلفوا يوم ما تتغيّر قاعدة.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useUser } from '@/firebase';
import {
  Loader2, ChevronRight, ChevronLeft, ShieldCheck, Settings2, AlertTriangle, Clock,
} from 'lucide-react';
import { PageHeader } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { businessYmd } from '@/lib/tz';
import { ATTENDANCE_MANAGER_ROLES } from '@/lib/attendance/settings-types';
import { DAY_LABELS_AR, type DayOfWeek } from '@/lib/shift-types';

interface DayCell {
  ymd: string;
  status: string;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  days: number;
  excused: boolean;
  autoCheckout: boolean;
  reasons: string[];
  amount: number;
}

interface Row {
  uid: string;
  name: string;
  role: string;
  salaryType: string;
  dayValue: number;
  deductionsEnabled: boolean;
  moneyOn: boolean;
  expectedDays: number;
  hoursMeasurable: boolean;
  totals: {
    lateMinutes: number; lateLabel: string;
    earlyLeaveMinutes: number; earlyLeaveLabel: string;
    absentCount: number; excusedCount: number;
    totalDays: number; totalDaysLabel: string;
    hoursShortfallDays: number;
  };
  amounts: { attendance: number; sla: number; total: number };
  slaViolations: number;
  days: DayCell[];
}

interface MonthResponse {
  monthKey: string;
  calendar: Array<{ ymd: string; day: number; weekday: DayOfWeek; holiday: boolean }>;
  rows: Row[];
  settings: { weeklyOffDays: DayOfWeek[]; systemEnabled: boolean; slaViolationsPerPenalty: number; slaPenaltyAmount: number };
}

/** لون الخانة حسب حالة اليوم — الأحمر للخصم، الأخضر للحضور النضيف. */
function cellStyle(c: DayCell, off: boolean): { cls: string; text: string } {
  if (off) return { cls: 'bg-surface border border-border/50 text-text-muted/60', text: '—' };
  if (c.excused) return { cls: 'bg-info/15 text-info', text: 'عذر' };
  if (c.status === 'absent') return { cls: 'bg-danger/20 text-danger font-bold', text: 'غ' };
  if (c.status === 'leave_planned') return { cls: 'bg-info/15 text-info', text: 'أج' };
  if (c.status === 'emergency') return { cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', text: 'ط' };
  if (c.days > 0) return { cls: 'bg-warning/15 text-warning font-semibold', text: String(c.days) };
  if (c.status === 'present_offline') return { cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300', text: 'م' };
  if (c.status === 'present_online') return { cls: 'bg-teal-500/15 text-teal-700 dark:text-teal-300', text: 'ب' };
  return { cls: 'bg-surface border border-border/50 text-text-muted/60', text: '·' };
}

function shiftMonth(mk: string, delta: number): string {
  let [y, m] = mk.split('-').map(Number);
  m += delta;
  while (m > 12) { m -= 12; y += 1; }
  while (m < 1) { m += 12; y -= 1; }
  return `${y}-${String(m).padStart(2, '0')}`;
}

export default function MonthlyAttendancePage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const { toast } = useToast();
  const role = (user as { role?: string })?.role;

  const [monthKey, setMonthKey] = useState(() => businessYmd().slice(0, 7));
  const [data, setData] = useState<MonthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<{ row: Row; cell: DayCell } | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (userLoading) return;
    if (!user) router.push('/login');
    else if (!role || !ATTENDANCE_MANAGER_ROLES.has(role)) router.push('/dashboard');
  }, [user, userLoading, role, router]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/attendance/month?month=${monthKey}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData((await res.json()) as MonthResponse);
    } catch {
      toast({ title: 'متعرفناش نحمّل الجدول', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [monthKey, toast]);

  useEffect(() => {
    if (!userLoading && user && role && ATTENDANCE_MANAGER_ROLES.has(role)) void load();
  }, [userLoading, user, role, load]);

  const offDays = useMemo(() => new Set(data?.settings.weeklyOffDays || []), [data]);
  const isToday = monthKey === businessYmd().slice(0, 7);
  // عدد الأيام اللي فاتت من الشهر المعروض. تحذير «النظام مش شغّال عليه» بيتقفل في
  // أول الشهر — يومين لسه مفيهمش شغل مش دليل على إعداد ناقص.
  const elapsedDays = useMemo(() => {
    const today = businessYmd();
    return (data?.calendar || []).filter((c) => c.ymd <= today).length;
  }, [data]);

  const setExcused = async (excused: boolean) => {
    if (!editing) return;
    setSaving(true);
    try {
      const res = await apiFetch('/api/attendance/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: editing.row.uid, ymd: editing.cell.ymd, excused, note }),
      });
      if (!res.ok) throw new Error(String(res.status));
      toast({ title: excused ? 'اتسجّل عذر ✅' : 'اترفع العذر' , description: 'الخصم هيتحدّث في المرتب مع أول تشغيل للكرون.' });
      setEditing(null);
      setNote('');
      await load();
    } catch (e) {
      toast({ title: 'مانفعش', description: String(e), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  if (userLoading || (loading && !data)) {
    return <div className="flex items-center justify-center py-24"><Loader2 className="h-6 w-6 animate-spin text-text-muted" /></div>;
  }

  return (
    <div className="min-w-0 max-w-full space-y-6 text-text">
      <AttendanceNav />
      <PageHeader
        title="جدول الحضور الشهري"
        description="كل موظف × كل يوم — والخصم اللي هيتطبّق على المرتب."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" asChild className="gap-2">
              <Link href="/dashboard/attendance/settings"><Settings2 className="h-4 w-4" /> الإعدادات</Link>
            </Button>
            <Button variant="outline" size="icon" onClick={() => setMonthKey(shiftMonth(monthKey, -1))} aria-label="الشهر اللي فات">
              <ChevronRight className="h-4 w-4" />
            </Button>
            <bdi className="tabular-nums font-mono text-sm w-20 text-center">{monthKey}</bdi>
            <Button variant="outline" size="icon" disabled={isToday} onClick={() => setMonthKey(shiftMonth(monthKey, 1))} aria-label="الشهر الجاي">
              <ChevronLeft className="h-4 w-4" />
            </Button>
          </div>
        }
      />

      {data && !data.settings.systemEnabled && (
        <div className="flex items-center gap-2 p-3 rounded-xl bg-warning/10 border border-warning/30 text-sm text-warning">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          نظام الخصومات مقفول من الإعدادات — الحضور بيتسجّل بس مفيش خصم فلوس بيتطبّق.
        </div>
      )}

      {/* مفتاح الألوان — الجدول مضغوط، فمن غيره الرموز مش هتتقري */}
      <div className="flex flex-wrap gap-3 text-xs text-text-muted">
        <Legend cls="bg-emerald-500" label="حاضر من المكتب (م)" />
        <Legend cls="bg-teal-500" label="حاضر من البيت (ب)" />
        <Legend cls="bg-warning" label="فيه خصم (الرقم = جزء اليوم)" />
        <Legend cls="bg-danger" label="غياب (غ)" />
        <Legend cls="bg-info" label="إجازة (أج) / عذر" />
        <Legend cls="bg-text-muted" label="إجازة أسبوعية / رسمية" />
      </div>

      {data?.rows.length === 0 && (
        <Card className="min-w-0 rounded-2xl border border-border bg-surface text-text shadow-sm"><CardContent className="py-10 text-center text-text-muted">مفيش موظفين متتبَّعين.</CardContent></Card>
      )}

      {data?.rows.map((row) => (
        <Card key={row.uid} className="min-w-0 rounded-2xl border border-border bg-surface text-text p-4 space-y-3 shadow-sm">
          <CardHeader className="p-0 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle className="text-base flex items-center gap-2">
                {row.name}
                <span className="text-xs font-normal text-text-muted">
                  {row.salaryType === 'fixed_plus_commission' ? 'ثابت + عمولة'
                    : row.salaryType === 'fixed' ? 'مرتب ثابت' : 'نسبة'}
                  {row.dayValue > 0 && <bdi className="tabular-nums">{` · قيمة اليوم ${row.dayValue} ج`}</bdi>}
                </span>
                {!row.moneyOn && (
                  <span className="text-[11px] rounded-full bg-surface border border-border text-text-muted px-2 py-0.5">تسجيل بدون خصم</span>
                )}
              </CardTitle>
              <div className="flex flex-wrap gap-3 text-sm">
                <Stat icon={<Clock className="h-3.5 w-3.5" />} label="إجمالي التأخير" value={row.totals.lateLabel} />
                <Stat label="غياب" value={`${row.totals.absentCount} يوم`} />
                <Stat label="أيام مخصومة" value={row.totals.totalDaysLabel} />
                <Stat label="مخالفات رد" value={String(row.slaViolations)} />
                <Stat
                  label="إجمالي الخصم"
                  value={`${row.amounts.total.toLocaleString('ar-EG')} ج`}
                  strong={row.amounts.total > 0}
                />
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {/* الصف اللي كل أيامه رمادية ومفيش خصم بيبان «نضيف» وهو في الحقيقة
                **مش متتبَّع أصلاً**. أشهر سبب: مودريتور من غير جدول شيفتات — الكود
                بيعتبره إجازة كل يوم عن قصد بدل ما يخمّن ميعاده ويغيّبه غلط. */}
            {row.expectedDays === 0 && elapsedDays >= 3 && (
              <div className="mb-3 flex items-start gap-2 p-2.5 rounded-xl bg-warning/10 border border-warning/30 text-xs text-warning">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  النظام مش شغّال على {row.name} الشهر ده — مفيش ولا يوم متوقّع منه شغل.
                  غالبًا جدول شيفتاته مش متسجّل في <Link href="/dashboard/shifts" className="underline">صفحة الشيفتات</Link>،
                  والمودريتور من غير جدول بيتعامل كأنه إجازة كل يوم (عشان مايتغيّبش غلط). ممكن كمان يكون
                  «تاريخ بدء النظام» بتاعه بعد الشهر ده.
                </span>
              </div>
            )}

            {/* الجدول بيتمدّ أفقياً جوّه حاويته — الصفحة نفسها مش المفروض تتزحلق */}
            <div className="min-w-0 max-w-full overflow-x-auto pb-1">
              <div className="flex gap-1 min-w-max">
                {data.calendar.map((cal) => {
                  const cell = row.days.find((d) => d.ymd === cal.ymd);
                  const off = offDays.has(cal.weekday) || cal.holiday;
                  const style = cell ? cellStyle(cell, off) : { cls: 'bg-surface border border-border/50 text-text-muted/60', text: '·' };
                  const tip = [
                    `${cal.day} — ${DAY_LABELS_AR[cal.weekday]}`,
                    cal.holiday ? 'أجازة رسمية' : null,
                    ...(cell?.reasons || []),
                    cell?.autoCheckout ? 'نسي الانصراف (قفل تلقائي)' : null,
                    cell && cell.amount > 0 ? `خصم ${cell.amount} ج` : null,
                  ].filter(Boolean).join(' · ');
                  return (
                    <button
                      key={cal.ymd}
                      type="button"
                      title={tip}
                      onClick={() => cell && setEditing({ row, cell })}
                      className={`w-9 shrink-0 rounded-lg text-[11px] py-1.5 text-center transition hover:ring-2 hover:ring-primary/40 ${style.cls}`}
                    >
                      <div className="opacity-60 text-[10px] leading-none"><bdi className="tabular-nums">{cal.day}</bdi></div>
                      <div className="leading-tight mt-0.5"><bdi className="tabular-nums">{style.text}</bdi></div>
                    </button>
                  );
                })}
              </div>
            </div>
          </CardContent>
        </Card>
      ))}

      {/* نافذة اليوم: تفاصيل الخصم + زر «معذور» */}
      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) { setEditing(null); setNote(''); } }}>
        <DialogContent className="border-border bg-surface text-text">
          <DialogHeader>
            <DialogTitle>{editing?.row.name} — <bdi className="tabular-nums">{editing?.cell.ymd}</bdi></DialogTitle>
            <DialogDescription>
              {editing?.cell.reasons.length
                ? editing.cell.reasons.join(' · ')
                : 'مفيش خصم على اليوم ده.'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-sm">
            <div className="flex justify-between"><span className="text-text-muted">الحالة</span><span>{editing?.cell.status}</span></div>
            <div className="flex justify-between"><span className="text-text-muted">التأخير</span><span><bdi className="tabular-nums">{editing?.cell.lateMinutes || 0}</bdi> دقيقة</span></div>
            <div className="flex justify-between"><span className="text-text-muted">انصراف بدري</span><span><bdi className="tabular-nums">{editing?.cell.earlyLeaveMinutes || 0}</bdi> دقيقة</span></div>
            <div className="flex justify-between font-medium">
              <span>الخصم</span>
              <span><bdi className="tabular-nums">{editing?.cell.days || 0}</bdi> يوم · <bdi className="tabular-nums">{editing?.cell.amount || 0}</bdi> ج</span>
            </div>
            {editing?.cell.excused && (
              <p className="text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 rounded p-2 text-xs">
                اليوم ده معذور حاليًا — بصفر خصم، وخارج عدّاد تكرار الغياب.
              </p>
            )}
            <div>
              <Label htmlFor="excuseNote" className="text-xs text-text-muted">سبب العذر (اختياري)</Label>
              <Input id="excuseNote" value={note} onChange={(e) => setNote(e.target.value)} placeholder="ظرف طارئ…" className="border-border bg-surface text-text rounded-lg h-9 tabular-nums" />
            </div>
          </div>

          <DialogFooter className="gap-2">
            {editing?.cell.excused ? (
              <Button variant="outline" disabled={saving} onClick={() => void setExcused(false)}>
                {saving && <Loader2 className="h-4 w-4 animate-spin me-2" />} رفع العذر
              </Button>
            ) : (
              <Button disabled={saving} onClick={() => void setExcused(true)} className="gap-2 bg-primary text-primary-foreground">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} اعتبره معذور
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Legend({ cls, label }: { cls: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`inline-block w-3.5 h-3.5 rounded ${cls}`} />
      {label}
    </span>
  );
}

function Stat({ icon, label, value, strong }: { icon?: React.ReactNode; label: string; value: string; strong?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {icon}
      <span className="text-text-muted text-xs">{label}</span>
      <bdi className={strong ? 'tabular-nums font-bold text-danger' : 'tabular-nums font-semibold'}>{value}</bdi>
    </span>
  );
}
