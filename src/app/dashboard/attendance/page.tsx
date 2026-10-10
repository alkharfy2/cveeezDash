'use client';

import { AttendanceNav } from '@/components/attendance/attendance-nav';

// Manager view for the WhatsApp employee-attendance feature. Merges the tracked
// staff roster (users) with the day's check-in docs (employee_attendance) so a
// manager sees EVERYONE's status — including designers, who the activity-based
// moderator attendance page can't see. Read-only (docs are Admin-SDK written).
import React, { useEffect, useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { PageHeader, Section } from '@/components/ds';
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
  present_offline: { label: 'حاضر أوفلاين', cls: 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' },
  present_online: { label: 'حاضر أونلاين', cls: 'bg-teal-500/10 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300' },
  leave_planned: { label: 'إجازة متفق عليها', cls: 'bg-sky-500/10 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300' },
  emergency: { label: 'طوارئ', cls: 'bg-amber-500/10 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300' },
  late_extended: { label: 'هيتأخر ربع ساعة', cls: 'bg-orange-500/10 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300' },
  absent: { label: 'غياب', cls: 'bg-rose-500/10 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300' },
  pending: { label: 'بانتظار', cls: 'bg-surface border border-border/50 text-text-muted' },
  none: { label: 'لم يسجّل', cls: 'bg-surface border border-border/50 text-text-muted' },
  no_phone: { label: 'لا يوجد رقم واتساب', cls: 'bg-red-500/10 text-red-700 dark:bg-red-950/40 dark:text-red-300' },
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
      // Missing WhatsApp affects reminders only; the sweep still evaluates attendance.
      const status: Status = (doc?.status as Status) || (s.noPhone ? 'no_phone' : 'none');
      return { ...s, status, checkInMs: tsMs(doc?.checkInAt), late: !!doc?.late, lateMinutes: doc?.lateMinutes || 0 };
    });
  }, [staff, docs]);

  const summary = useMemo(() => {
    const c = { present: 0, late: 0, leave: 0, emergency: 0, absent: 0, none: 0, noPhone: 0 } as Record<string, number>;
    for (const r of rows) {
      if (r.late === true) c.late++;
      if (r.status === 'present_offline' || r.status === 'present_online') c.present++;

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
    return <div className="py-20 text-center text-sm text-text-muted">غير مصرّح بعرض هذه الصفحة.</div>;
  }

  return (
    <div className="min-w-0 max-w-full space-y-6 text-text">
      <AttendanceNav />
      <PageHeader
        title={<><Users2 className="inline-block h-6 w-6 text-emerald-600 me-2" /> الحضور والغياب</>}
        description="تسجيل الحضور عبر واتساب — المصممين والمودريتور."
        actions={
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 bg-surface border border-border p-1 rounded-lg">
            <Button variant="outline" size="sm" onClick={() => shiftDay(-1)}><ChevronRight className="h-4 w-4" /></Button>
            <input
              type="date"
              value={ymd}
              max={businessYmd()}
              onChange={(e) => e.target.value && setYmd(e.target.value)}
              className="border px-2 py-1.5 text-sm border-border bg-surface text-text rounded-lg h-9 tabular-nums"
            />
            <Button variant="outline" size="sm" onClick={() => shiftDay(1)} disabled={isToday}><ChevronLeft className="h-4 w-4" /></Button>
          </div>
        }
      />

      {/* Summary tiles */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { k: 'present', label: 'حاضر', v: summary.present, cls: 'text-success' },
          { k: 'late', label: 'متأخر ¼', v: summary.late, cls: 'text-warning' },
          { k: 'leave', label: 'إجازة', v: summary.leave, cls: 'text-info' },
          { k: 'emergency', label: 'طوارئ', v: summary.emergency, cls: 'text-amber-500' },
          { k: 'absent', label: 'غياب', v: summary.absent, cls: 'text-danger' },
          { k: 'none', label: 'لم يسجّل', v: summary.none, cls: 'text-text-muted' },
        ].map((t) => (
          <Card key={t.k} className="rounded-xl border border-border bg-surface text-text">
            <CardContent className="p-3.5 text-center">
              <div className={`tabular-nums text-2xl font-bold ${t.cls}`}><bdi>{t.v}</bdi></div>
              <div className="text-xs text-text-muted mt-1">{t.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      {summary.noPhone > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 dark:border-red-900/50 dark:bg-red-950/30 px-3 py-2 text-sm text-red-700 dark:text-red-300">
          ⚠️ <bdi className="tabular-nums">{summary.noPhone}</bdi> موظف مفعّل للحضور من غير رقم واتساب صحيح — مش هيوصله تنبيه ولا هيتسجّل غيابه. صحّح الرقم من إدارة المستخدمين.
        </div>
      )}

      <Section title={<>
            سجل يوم <bdi className="tabular-nums">{ymd}</bdi> {isToday && <span className="text-xs font-normal text-text-muted">(النهاردة)</span>}
          </>} className="min-w-0 rounded-2xl">
        <div>
          {staff === null ? (
            <div className="space-y-2">
              {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </div>
          ) : rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-text-muted">مفيش موظفين مفعّل لهم تتبّع الحضور بعد. فعّلها من إدارة المستخدمين.</p>
          ) : (
            <div className="min-w-0 max-w-full overflow-x-auto rounded-xl border border-border bg-surface">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-surface/50 text-xs font-semibold text-text-muted">
                    <th className="text-start py-2 px-2 font-medium">الاسم</th>
                    <th className="text-start py-2 px-2 font-medium">الدور</th>
                    <th className="text-start py-2 px-2 font-medium">النوع</th>
                    <th className="text-start py-2 px-2 font-medium">الحالة</th>
                    <th className="text-start py-2 px-2 font-medium">وقت الحضور</th>
                    <th className="text-start py-2 px-2 font-medium">تعديل</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const meta = STATUS_META[r.status];
                    return (
                      <tr key={r.uid} className="border-b border-border last:border-0 hover:bg-surface/60 transition-colors text-text">
                        <td className="py-2.5 px-2 font-medium">{r.name}</td>
                        <td className="py-2.5 px-2 text-text-muted">{ROLE_LABEL[r.role] || r.role}</td>
                        <td className="py-2.5 px-2 text-text-muted">{r.mode === 'remote' ? 'ريموت' : 'مكتب'}</td>
                        <td className="py-2.5 px-2">
                          <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-medium ${meta.cls}`}>{meta.label}</span>
                          {r.late && (
                            <span className="ms-1 inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold bg-warning/10 text-warning">
                              متأخر <bdi className="tabular-nums">{r.lateMinutes}</bdi>د
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-text-muted"><bdi className="tabular-nums">{r.checkInMs ? formatBusinessTime(r.checkInMs) : '—'}</bdi></td>
                        <td className="py-2.5 px-2">
                          <select
                            defaultValue=""
                            onChange={(e) => { override(r.uid, e.target.value); e.target.value = ''; }}
                            className="border px-2 py-1 text-xs border-border bg-surface text-text rounded-md h-9 focus:ring-1 focus:ring-primary"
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
        </div>
      </Section>

      {/* Monthly office/home breakdown — for the owner's penalty/bonus review */}
      <Section title={<>
              <CalendarRange className="inline-block h-5 w-5 text-teal-600 me-2" /> ملخص الشهر (مكتب / بيت)
            </>} className="min-w-0 rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">

            <input
              type="month"
              value={month}
              max={businessYmd().slice(0, 7)}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
              className="border px-2 py-1.5 text-sm border-border bg-surface text-text rounded-lg h-9 tabular-nums"
            />
          </div>
        </div>
        <div>
          {staff === null ? (
            <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : monthlyRows.length === 0 ? (
            <p className="py-6 text-center text-sm text-text-muted">مفيش موظفين متتبّعين.</p>
          ) : (
            <div className="min-w-0 max-w-full overflow-x-auto rounded-xl border border-border bg-surface">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-surface/50 text-xs font-semibold text-text-muted">
                    <th className="text-start py-2 px-2 font-medium">الاسم</th>
                    <th className="text-start py-2 px-2 font-medium">النوع</th>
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
                    <tr key={r.uid} className="border-b border-border last:border-0 hover:bg-surface/60 transition-colors text-text">
                      <td className="py-2 px-2 font-medium">{r.name}</td>
                      <td className="py-2 px-2 text-text-muted">{r.policy === 'office_only' ? 'مكتب دائم' : 'هايبرد'}</td>
                      <td className="py-2 px-2 text-center text-emerald-600 font-semibold"><bdi className="tabular-nums">{r.agg.officeDays}</bdi></td>
                      <td className="py-2 px-2 text-center text-sky-600 font-semibold"><bdi className="tabular-nums">{r.agg.homeDays}</bdi></td>
                      <td className="py-2 px-2 text-center text-text-muted"><bdi className="tabular-nums">{r.agg.quota}</bdi></td>
                      <td className={`py-2 px-2 text-center font-semibold ${r.agg.overQuota > 0 ? 'text-danger' : 'text-text-muted'}`}><bdi className="tabular-nums">{r.agg.overQuota}</bdi></td>
                      <td className={`py-2 px-2 text-center font-semibold ${r.agg.penalty > 0 ? 'text-danger' : 'text-text-muted'}`}><bdi className="tabular-nums">{r.agg.penalty > 0 ? `${r.agg.penalty} ج` : '—'}</bdi></td>
                      <td className={`py-2 px-2 text-center font-semibold ${r.agg.officeOverQuota > 0 ? 'text-emerald-600' : 'text-text-muted'}`}><bdi className="tabular-nums">{r.agg.officeOverQuota || '—'}</bdi></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-[11px] text-text-muted mt-3">
                الخصم بيتحسب ويتسجّل تلقائيًا في «الجزاءات» بصفحة المحاسبة. «مكتب فوق النصاب» = مرشّح للمكافأة — تقدر تضيفها يدويًا من المحاسبة (بند «مكافأة»).
              </p>
            </div>
          )}
        </div>
      </Section>
    </div>
  );
}
