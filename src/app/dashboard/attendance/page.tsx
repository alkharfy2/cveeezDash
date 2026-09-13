'use client';

// Manager view for the WhatsApp employee-attendance feature. Merges the tracked
// staff roster (users) with the day's check-in docs (employee_attendance) so a
// manager sees EVERYONE's status — including designers, who the activity-based
// moderator attendance page can't see. Read-only (docs are Admin-SDK written).
import React, { useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useFirestore, useUser } from '@/firebase';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { businessYmd, formatBusinessTime } from '@/lib/tz';
import { safeNormalizePhone } from '@/lib/phone';
import { apiFetch } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { ChevronRight, ChevronLeft, Users2, CalendarRange } from 'lucide-react';
import { computeMonthlyAttendance } from '@/lib/attendance/monthly';
import type { AttendancePolicy } from '@/lib/types/user';
import type { EmployeeAttendanceStatus } from '@/lib/attendance/employee-checkin';

type Status =
  | 'present_offline' | 'present_online' | 'leave_planned'
  | 'emergency' | 'late_extended' | 'absent' | 'pending' | 'none' | 'no_phone';

const STATUS_META: Record<Status, { label: string; cls: string }> = {
  present_offline: { label: 'حاضر أوفلاين', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' },
  present_online: { label: 'حاضر أونلاين', cls: 'bg-teal-100 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300' },
  leave_planned: { label: 'إجازة متفق عليها', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300' },
  emergency: { label: 'طوارئ', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300' },
  late_extended: { label: 'هيتأخر ربع ساعة', cls: 'bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300' },
  absent: { label: 'غياب', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300' },
  pending: { label: 'بانتظار', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
  none: { label: 'لم يسجّل', cls: 'bg-slate-100 text-slate-500 dark:bg-slate-800/60 dark:text-slate-400' },
  no_phone: { label: 'لا يوجد رقم واتساب', cls: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300' },
};

const ROLE_LABEL: Record<string, string> = {
  moderator: 'مودريتور', designer: 'مصمم', team_leader: 'قائد فريق',
  moderator_manager: 'مدير مودريتور', designer_manager: 'مدير مصممين',
};

const STAFF_ROLES = ['moderator', 'designer', 'team_leader', 'moderator_manager', 'designer_manager'];
const ALLOWED_VIEWERS = ['admin', 'team_leader', 'moderator_manager', 'designer_manager'];

interface StaffRow {
  uid: string;
  name: string;
  role: string;
  mode: 'office' | 'remote';
  policy: AttendancePolicy;
  tracked: boolean;
  noPhone: boolean;
}

function nextMonthKey(mk: string): string {
  let [y, m] = mk.split('-').map(Number);
  m += 1;
  if (m === 13) { m = 1; y += 1; }
  return `${y}-${String(m).padStart(2, '0')}`;
}
interface CheckinDoc {
  uid: string;
  status?: Status;
  checkInAt?: { toMillis?: () => number };
  markedAbsentAtMs?: number;
  late?: boolean;
  lateMinutes?: number;
}

const OVERRIDE_OPTIONS: { value: string; label: string }[] = [
  { value: 'present_offline', label: 'حاضر أوفلاين' },
  { value: 'present_online', label: 'حاضر أونلاين' },
  { value: 'leave_planned', label: 'إجازة' },
  { value: 'emergency', label: 'طوارئ' },
  { value: 'absent', label: 'غياب' },
];

function tsMs(v: { toMillis?: () => number } | undefined): number | null {
  return v && typeof v.toMillis === 'function' ? v.toMillis() : null;
}

export default function AttendancePage() {
  const firestore = useFirestore();
  const { user, loading: userLoading } = useUser();
  const { toast } = useToast();
  const [ymd, setYmd] = useState(() => businessYmd());
  const [staff, setStaff] = useState<StaffRow[] | null>(null);
  const [docs, setDocs] = useState<Record<string, CheckinDoc>>({});
  const [month, setMonth] = useState(() => businessYmd().slice(0, 7));
  const [monthStatus, setMonthStatus] = useState<Record<string, Record<string, EmployeeAttendanceStatus>>>({});

  // Tracked staff roster (live).
  useEffect(() => {
    if (!firestore) return;
    const q = query(collection(firestore, 'users'), where('role', 'in', STAFF_ROLES));
    return onSnapshot(
      q,
      (snap) => {
        const rows: StaffRow[] = [];
        snap.forEach((d) => {
          const u = d.data() as Record<string, unknown>;
          if (u.isActive === false) return;
          const ap = u.attendanceProfile as { mode?: string; track?: boolean; policy?: string } | undefined;
          const role = String(u.role);
          const autoTrack = role === 'moderator' || role === 'designer';
          const tracked = ap?.track === false ? false : ap?.track === true ? true : autoTrack;
          if (!tracked) return;
          rows.push({
            uid: (u.uid as string) || d.id,
            name: (u.name as string) || '—',
            role,
            mode: ap?.mode === 'remote' ? 'remote' : 'office',
            policy: ap?.policy === 'office_only' ? 'office_only' : 'hybrid',
            tracked,
            noPhone: !safeNormalizePhone(u.phoneNumber as string | undefined),
          });
        });
        rows.sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name, 'ar'));
        setStaff(rows);
      },
      () => setStaff([]),
    );
  }, [firestore]);

  // The day's check-in docs (live).
  useEffect(() => {
    if (!firestore) return;
    const q = query(collection(firestore, 'employee_attendance'), where('ymd', '==', ymd));
    return onSnapshot(
      q,
      (snap) => {
        const map: Record<string, CheckinDoc> = {};
        snap.forEach((d) => {
          const data = d.data() as CheckinDoc;
          if (data.uid) map[data.uid] = data;
        });
        setDocs(map);
      },
      () => setDocs({}),
    );
  }, [firestore, ymd]);

  // The selected month's check-in docs (all employees) — one range query, grouped by uid.
  useEffect(() => {
    if (!firestore) return;
    const q = query(
      collection(firestore, 'employee_attendance'),
      where('ymd', '>=', `${month}-01`),
      where('ymd', '<', `${nextMonthKey(month)}-01`),
    );
    return onSnapshot(
      q,
      (snap) => {
        const map: Record<string, Record<string, EmployeeAttendanceStatus>> = {};
        snap.forEach((d) => {
          const data = d.data() as { uid?: string; ymd?: string; status?: string };
          if (data.uid && data.ymd && data.status) {
            (map[data.uid] ||= {})[data.ymd] = data.status as EmployeeAttendanceStatus;
          }
        });
        setMonthStatus(map);
      },
      () => setMonthStatus({}),
    );
  }, [firestore, month]);

  const monthlyRows = useMemo(() => {
    return (staff || []).map((s) => ({
      ...s,
      agg: computeMonthlyAttendance({ monthKey: month, policy: s.policy, statusByYmd: monthStatus[s.uid] || {} }),
    }));
  }, [staff, monthStatus, month]);

  const rows = useMemo(() => {
    return (staff || []).map((s) => {
      const doc = docs[s.uid];
      // No doc yet: distinguish "لم يسجّل" from a staff member with no WhatsApp on file
      // (the sweep structurally can't remind/absent them — surface it so managers notice).
      const status: Status = (doc?.status as Status) || (s.noPhone ? 'no_phone' : 'none');
      return { ...s, status, checkInMs: tsMs(doc?.checkInAt), late: !!doc?.late, lateMinutes: doc?.lateMinutes || 0 };
    });
  }, [staff, docs]);

  const summary = useMemo(() => {
    const c = { present: 0, late: 0, leave: 0, emergency: 0, absent: 0, none: 0, noPhone: 0 } as Record<string, number>;
    for (const r of rows) {
      if (r.status === 'present_offline' || r.status === 'present_online') c.present++;
      else if (r.status === 'late_extended') c.late++;
      else if (r.status === 'leave_planned') c.leave++;
      else if (r.status === 'emergency') c.emergency++;
      else if (r.status === 'absent') c.absent++;
      else if (r.status === 'no_phone') c.noPhone++;
      else c.none++; // 'none' or 'pending'
    }
    return c;
  }, [rows]);

  const shiftDay = (delta: number) => {
    const d = new Date(`${ymd}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + delta);
    setYmd(d.toISOString().slice(0, 10));
  };
  const isToday = ymd === businessYmd();

  // Manager override for the selected day (accept a closed check-in, or fix any status).
  const override = async (uid: string, status: string) => {
    if (!status) return;
    try {
      const res = await apiFetch('/api/attendance/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid, ymd, status }),
      });
      if (!res.ok) throw new Error();
      toast({ title: 'تم التعديل ✅' });
    } catch {
      toast({ variant: 'destructive', title: 'تعذّر التعديل' });
    }
  };

  // Deny unless the role is KNOWN and allowed. `user.role &&` used to short-circuit, so a
  // profile whose role had not resolved (or was empty) rendered the full roster.
  if (!userLoading && (!user || !ALLOWED_VIEWERS.includes(user.role ?? ''))) {
    return <div className="py-20 text-center text-sm text-muted-foreground">غير مصرّح بعرض هذه الصفحة.</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold flex items-center gap-2">
            <Users2 className="h-6 w-6 text-emerald-600" /> الحضور والغياب
          </h1>
          <p className="text-sm text-muted-foreground">تسجيل الحضور عبر واتساب — المصممين والمودريتور.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => shiftDay(-1)}><ChevronRight className="h-4 w-4" /></Button>
          <input
            type="date"
            value={ymd}
            max={businessYmd()}
            onChange={(e) => e.target.value && setYmd(e.target.value)}
            className="rounded-md border bg-background px-2 py-1.5 text-sm"
          />
          <Button variant="outline" size="sm" onClick={() => shiftDay(1)} disabled={isToday}><ChevronLeft className="h-4 w-4" /></Button>
        </div>
      </div>

      {/* Summary tiles */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { k: 'present', label: 'حاضر', v: summary.present, cls: 'text-emerald-600' },
          { k: 'late', label: 'متأخر ¼', v: summary.late, cls: 'text-orange-600' },
          { k: 'leave', label: 'إجازة', v: summary.leave, cls: 'text-sky-600' },
          { k: 'emergency', label: 'طوارئ', v: summary.emergency, cls: 'text-amber-600' },
          { k: 'absent', label: 'غياب', v: summary.absent, cls: 'text-rose-600' },
          { k: 'none', label: 'لم يسجّل', v: summary.none, cls: 'text-slate-500' },
        ].map((t) => (
          <Card key={t.k}>
            <CardContent className="p-4 text-center">
              <div className={`text-2xl font-bold ${t.cls}`}>{t.v}</div>
              <div className="text-xs text-muted-foreground mt-1">{t.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      {summary.noPhone > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 dark:border-red-900/50 dark:bg-red-950/30 px-3 py-2 text-sm text-red-700 dark:text-red-300">
          ⚠️ {summary.noPhone} موظف مفعّل للحضور من غير رقم واتساب صحيح — مش هيوصله تنبيه ولا هيتسجّل غيابه. صحّح الرقم من إدارة المستخدمين.
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">
            سجل يوم {ymd} {isToday && <span className="text-xs font-normal text-muted-foreground">(النهاردة)</span>}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {staff === null ? (
            <div className="space-y-2">
              {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </div>
          ) : rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">مفيش موظفين مفعّل لهم تتبّع الحضور بعد. فعّلها من إدارة المستخدمين.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground text-xs">
                    <th className="text-right py-2 px-2 font-medium">الاسم</th>
                    <th className="text-right py-2 px-2 font-medium">الدور</th>
                    <th className="text-right py-2 px-2 font-medium">النوع</th>
                    <th className="text-right py-2 px-2 font-medium">الحالة</th>
                    <th className="text-right py-2 px-2 font-medium">وقت الحضور</th>
                    <th className="text-right py-2 px-2 font-medium">تعديل</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const meta = STATUS_META[r.status];
                    return (
                      <tr key={r.uid} className="border-b last:border-0 hover:bg-slate-50 dark:hover:bg-slate-900/40">
                        <td className="py-2.5 px-2 font-medium">{r.name}</td>
                        <td className="py-2.5 px-2 text-muted-foreground">{ROLE_LABEL[r.role] || r.role}</td>
                        <td className="py-2.5 px-2 text-muted-foreground">{r.mode === 'remote' ? 'ريموت' : 'مكتب'}</td>
                        <td className="py-2.5 px-2">
                          <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-medium ${meta.cls}`}>{meta.label}</span>
                          {r.late && (
                            <span className="mr-1 inline-block rounded-full px-2 py-0.5 text-[11px] font-medium bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300">
                              متأخر {r.lateMinutes}د
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-muted-foreground">{r.checkInMs ? formatBusinessTime(r.checkInMs) : '—'}</td>
                        <td className="py-2.5 px-2">
                          <select
                            defaultValue=""
                            onChange={(e) => { override(r.uid, e.target.value); e.target.value = ''; }}
                            className="rounded-md border bg-background px-1.5 py-1 text-xs text-muted-foreground"
                          >
                            <option value="">تعديل…</option>
                            {OVERRIDE_OPTIONS.map((o) => (
                              <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Monthly office/home breakdown — for the owner's penalty/bonus review */}
      <Card>
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <CardTitle className="text-lg flex items-center gap-2">
              <CalendarRange className="h-5 w-5 text-teal-600" /> ملخص الشهر (مكتب / بيت)
            </CardTitle>
            <input
              type="month"
              value={month}
              max={businessYmd().slice(0, 7)}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
              className="rounded-md border bg-background px-2 py-1.5 text-sm"
            />
          </div>
        </CardHeader>
        <CardContent>
          {staff === null ? (
            <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : monthlyRows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">مفيش موظفين متتبّعين.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground text-xs">
                    <th className="text-right py-2 px-2 font-medium">الاسم</th>
                    <th className="text-right py-2 px-2 font-medium">النوع</th>
                    <th className="text-center py-2 px-2 font-medium">مكتب</th>
                    <th className="text-center py-2 px-2 font-medium">بيت</th>
                    <th className="text-center py-2 px-2 font-medium">النصيب</th>
                    <th className="text-center py-2 px-2 font-medium">فوق النصاب</th>
                    <th className="text-center py-2 px-2 font-medium">الخصم</th>
                    <th className="text-center py-2 px-2 font-medium">مكتب فوق النصاب</th>
                  </tr>
                </thead>
                <tbody>
                  {monthlyRows.map((r) => (
                    <tr key={r.uid} className="border-b last:border-0 hover:bg-slate-50 dark:hover:bg-slate-900/40">
                      <td className="py-2 px-2 font-medium">{r.name}</td>
                      <td className="py-2 px-2 text-muted-foreground">{r.policy === 'office_only' ? 'مكتب دائم' : 'هايبرد'}</td>
                      <td className="py-2 px-2 text-center text-emerald-600 font-semibold">{r.agg.officeDays}</td>
                      <td className="py-2 px-2 text-center text-sky-600 font-semibold">{r.agg.homeDays}</td>
                      <td className="py-2 px-2 text-center text-muted-foreground">{r.agg.quota}</td>
                      <td className={`py-2 px-2 text-center font-semibold ${r.agg.overQuota > 0 ? 'text-red-600' : 'text-slate-400'}`}>{r.agg.overQuota}</td>
                      <td className={`py-2 px-2 text-center font-semibold ${r.agg.penalty > 0 ? 'text-red-600' : 'text-slate-400'}`}>{r.agg.penalty > 0 ? `${r.agg.penalty} ج` : '—'}</td>
                      <td className={`py-2 px-2 text-center font-semibold ${r.agg.officeOverQuota > 0 ? 'text-emerald-600' : 'text-slate-400'}`}>{r.agg.officeOverQuota || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-[11px] text-muted-foreground mt-3">
                الخصم بيتحسب ويتسجّل تلقائيًا في «الجزاءات» بصفحة المحاسبة. «مكتب فوق النصاب» = مرشّح للمكافأة — تقدر تضيفها يدويًا من المحاسبة (بند «مكافأة»).
              </p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
