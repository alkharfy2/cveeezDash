'use client';

// ويدجت الحضور والانصراف اليومي على الصفحة الرئيسية للموظفين المتتبَّعين.
// الكتابة عن طريق /api/attendance/check-in و /check-out (Admin SDK)، والقراءة الحيّة
// لمستند اليوم بتاعه هو بس (employee_attendance مقروء للموظفين).
//
// حضور البيت يحتاج إذن الموقع؛ السيرفر يتحقق من الإحداثيات الخام.
// حضور **وانصراف** المكتب لازم يتسجّلوا من جوّه نطاق المكتب (قرار المالك، أكتوبر 2026)
// — والحكم في السيرفر.
import { useEffect, useMemo, useState } from 'react';
import { doc, type DocumentReference } from 'firebase/firestore';
import { useFirestore, useDoc } from '@/firebase';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { businessWeekday, businessYmd, formatBusinessTime } from '@/lib/tz';
import { DAY_LABELS_AR } from '@/lib/shift-types';
import {
  Building2, Home, Plane, AlertTriangle, Loader2, CheckCircle2, CalendarClock,
  LogOut, MapPin, MapPinOff, History, ChevronDown, type LucideIcon,
} from 'lucide-react';
import { LeaveRequestDialog } from '@/components/dashboard/leave-request-dialog';
import type { User } from '@/lib/types';

type CheckinStatus = 'present_offline' | 'present_online' | 'leave_planned' | 'emergency';

const OPTIONS: { status: CheckinStatus; label: string; icon: LucideIcon }[] = [
  { status: 'present_offline', label: 'حاضر من المكتب', icon: Building2 },
  { status: 'present_online', label: 'حاضر من البيت', icon: Home },
  { status: 'leave_planned', label: 'إجازة', icon: Plane },
  { status: 'emergency', label: 'طوارئ', icon: AlertTriangle },
];

const STATUS_LABEL: Record<string, string> = {
  present_offline: 'حاضر من المكتب',
  present_online: 'حاضر من البيت',
  leave_planned: 'إجازة',
  emergency: 'طوارئ',
  absent: 'غياب',
  late_extended: 'متأخر ربع ساعة',
  pending: 'بانتظار التسجيل',
};

const PRESENT: ReadonlySet<string> = new Set(['present_offline', 'present_online']);

interface TodayDoc {
  status?: string;
  checkInAt?: { toMillis?: () => number };
  checkOutAtMs?: number;
  autoCheckout?: boolean;
  shiftEndMs?: number;
  /** آخر ميعاد لزرار الانصراف (الصباحي لحد 7) — بيتكتب وقت الحضور. */
  checkoutUntilMs?: number;
  locationVerified?: boolean;
  earlyLeaveMinutes?: number;
  workedMinutes?: number;
}

interface GeoFix { lat: number; lng: number; accuracy: number | null }

/** يطلب موقع الجهاز ويميّز رفض الإذن عن فشل تحديد الموقع. */
function getFix(): Promise<{ location: GeoFix | null; permissionDenied: boolean }> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve({ location: null, permissionDenied: false });
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ location: {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
      }, permissionDenied: false }),
      (error) => resolve({ location: null, permissionDenied: error.code === 1 }),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  });
}

export function DailyCheckinWidget({ user }: { user: User }) {
  const firestore = useFirestore();
  const { toast } = useToast();
  const [busy, setBusy] = useState<CheckinStatus | 'checkout' | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [locating, setLocating] = useState(false);
  // ساعة بتتحدّث كل نص دقيقة عشان زرار الانصراف يختفي لوحده بعد آخر ميعاد.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const requireLocation = user.attendanceProfile?.requireLocation === true;

  const ymd = businessYmd(nowMs);
  // useDoc بيعيد الاشتراك لما المرجع يتغيّر — من غير useMemo كان كل تحديث للساعة
  // (كل 30 ثانية) هيفتح listener جديد ويحسب قراءة.
  const ref = useMemo(
    () => (firestore ? (doc(firestore, 'employee_attendance', `${ymd}_${user.uid}`) as DocumentReference<TodayDoc>) : null),
    [firestore, ymd, user.uid],
  );
  const { data: today } = useDoc<TodayDoc>(ref);

  const current = today?.status;
  const isResolved = !!current && OPTIONS.some((o) => o.status === current);
  const isPresent = !!current && PRESENT.has(current);
  const checkInMs = today?.checkInAt?.toMillis?.();
  const checkedOut = !!today?.checkOutAtMs;
  const checkoutUntilMs = Math.max(today?.checkoutUntilMs ?? 0, today?.shiftEndMs ?? 0);
  const checkoutOpen = isPresent && !checkedOut && (checkoutUntilMs <= 0 || nowMs <= checkoutUntilMs);

  const submit = async (status: CheckinStatus) => {
    if (status === 'leave_planned' || status === 'emergency') {
      setLeaveOpen(true);
      return;
    }
    setBusy(status);
    try {
      // GPS مطلوب للبيت (يتأكّد إنه بيته) وللمكتب (لازم يكون في المكتب) — الحكم في السيرفر.
      let location: GeoFix | null = null;
      let permissionDenied = false;
      if (status === 'present_online' || status === 'present_offline') {
        setLocating(true);
        const fix = await getFix();
        location = fix.location;
        permissionDenied = fix.permissionDenied;
        setLocating(false);
      }

      const res = await apiFetch('/api/attendance/check-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, location, permissionDenied }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string; message?: string; rejected?: boolean; late?: boolean; lateMinutes?: number;
        location?: { verified: boolean; reasonAr: string; distanceMeters: number | null; label: string | null } | null;
      };
      if (res.status === 409 && data.rejected) {
        toast({ variant: 'destructive', title: 'الحضور اتقفل', description: 'اتأخرت عن ميعادك أكتر من المسموح — كلّم الإدارة عشان يتسجّل.' });
        return;
      }
      if (data.error === 'not-at-office') {
        toast({ variant: 'destructive', title: 'الحضور ماتسجّلش', description: data.message });
        return;
      }
      if (!res.ok) throw new Error(data?.message || data?.error || 'failed');

      const bits = [`اتسجّل: ${STATUS_LABEL[status]}`];
      if (data.late) bits.push(`متأخر ${data.lateMinutes} دقيقة`);
      if (data.location) {
        bits.push(data.location.verified
          ? `الموقع اتأكّد ✅${data.location.label ? ` (${data.location.label})` : ''}`
          : `⚠️ موقع غير مؤكد — ${data.location.reasonAr}`);
      }
      toast({ title: 'تم ✅', description: bits.join(' · ') });
    } catch (e) {
      toast({ variant: 'destructive', title: 'حصل خطأ', description: (e as Error)?.message || 'حاول تاني' });
    } finally {
      setLocating(false);
      setBusy(null);
    }
  };

  const checkOut = async () => {
    setBusy('checkout');
    try {
      let location: GeoFix | null = null;
      let permissionDenied = false;
      // حاضر من المكتب = الانصراف لازم يتسجّل من المكتب (قرار المالك)، فالموقع مطلوب دايمًا.
      if (current === 'present_offline' || requireLocation) {
        setLocating(true);
        const fix = await getFix();
        location = fix.location;
        permissionDenied = fix.permissionDenied;
        setLocating(false);
      }
      const res = await apiFetch('/api/attendance/check-out', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location, permissionDenied }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean; message?: string; error?: string;
        workedLabel?: string; earlyLeaveLabel?: string | null;
      };
      if (!res.ok) {
        toast({ variant: 'destructive', title: 'الانصراف ماتسجّلش', description: data.message || data.error || 'حاول تاني' });
        return;
      }
      toast({
        title: 'مع السلامة 👋',
        description: data.earlyLeaveLabel
          ? `اشتغلت ${data.workedLabel} — ⚠️ انصراف بدري بـ${data.earlyLeaveLabel}`
          : `اشتغلت ${data.workedLabel}`,
      });
    } catch (e) {
      toast({ variant: 'destructive', title: 'حصل خطأ', description: (e as Error)?.message || 'حاول تاني' });
    } finally {
      setLocating(false);
      setBusy(null);
    }
  };

  return (
    <Card className="border-emerald-200 dark:border-emerald-900/50">
      <CardContent className="p-4">
        <div className="flex items-center gap-2 mb-3">
          <CalendarClock className="h-5 w-5 text-emerald-600" />
          <div className="min-w-0">
            <h3 className="font-semibold leading-tight">تسجيل حضور النهاردة</h3>
            {isResolved ? (
              <p className="text-xs text-emerald-600 flex items-center gap-1 flex-wrap">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> {STATUS_LABEL[current!]}
                {checkInMs ? ` · ${formatBusinessTime(checkInMs)}` : ''}
                {checkedOut
                  ? ` · انصراف ${formatBusinessTime(today?.checkOutAtMs)}${today?.autoCheckout ? ' (اتقفل تلقائي على نهاية الشيفت)' : ''}`
                  : ' — تقدر تغيّره لو عايز'}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">اختار مكانك النهاردة</p>
            )}
            {current === 'present_online' && (
              <p className={`text-xs flex items-center gap-1 mt-0.5 ${today?.locationVerified ? 'text-emerald-600' : 'text-amber-600'}`}>
                {today?.locationVerified
                  ? <><MapPin className="h-3.5 w-3.5" /> الموقع اتأكّد</>
                  : <><MapPinOff className="h-3.5 w-3.5" /> الموقع مش مؤكد — الإدارة هتراجعه</>}
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {OPTIONS.map((o) => {
            const active = current === o.status;
            const Icon = o.icon;
            return (
              <Button
                key={o.status}
                type="button"
                variant={active ? 'default' : 'outline'}
                disabled={busy !== null}
                onClick={() => submit(o.status)}
                className="h-auto py-2.5 flex-col gap-1"
              >
                {busy === o.status ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
                <span className="text-xs">{o.label}</span>
              </Button>
            );
          })}
        </div>

        {/* الانصراف بيظهر بس بعد حضور فعلي ولحد آخر ميعاد للانصراف — والسيرفر بيرفض غير كده برضه. */}
        {checkoutOpen && (
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== null}
              onClick={checkOut}
              className="w-full mt-2 gap-2"
            >
              {busy === 'checkout' ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
              تسجيل الانصراف
            </Button>
            <p className="text-[11px] text-muted-foreground mt-1">
              {current === 'present_offline' ? 'الانصراف لازم يتسجّل وانت في المكتب. ' : ''}
              {checkoutUntilMs > 0 ? `متاح لحد ${formatBusinessTime(checkoutUntilMs)} — بعدها اليوم بيتقفل لوحده ويتحسب «نسي الانصراف».` : ''}
            </p>
          </>
        )}
        {isPresent && !checkedOut && !checkoutOpen && (
          <p className="text-xs text-muted-foreground mt-2">
            ميعاد تسجيل الانصراف خلص — اليوم هيتقفل تلقائي ويتحسب «نسي الانصراف».
          </p>
        )}

        {locating && (
          <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
            <Loader2 className="h-3 w-3 animate-spin" /> بنحدّد موقعك… اسمح للمتصفح بالوصول للموقع.
          </p>
        )}

        <div className="flex flex-wrap gap-1 mt-2 pt-2 border-t">
          <LeaveRequestDialog kind="leave" open={leaveOpen} onOpenChange={setLeaveOpen} />
          <LeaveRequestDialog kind="appeal" />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1.5 text-xs"
            aria-expanded={logOpen}
            onClick={() => setLogOpen((v) => !v)}
          >
            <History className="h-3.5 w-3.5" /> سجل حضوري الشهر ده
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${logOpen ? 'rotate-180' : ''}`} />
          </Button>
        </div>

        {logOpen && <MyMonthLog />}
      </CardContent>
    </Card>
  );
}

interface MonthDay {
  ymd: string;
  status: string;
  checkInMs: number | null;
  checkOutMs: number | null;
  autoCheckout: boolean;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  excused: boolean;
  notes?: string[];
}

interface MonthLog {
  totals: { present: number; absent: number; lateDays: number; lateLabel: string };
  days: MonthDay[];
}

const LOG_STATUS: Record<string, { label: string; tone: string }> = {
  present_offline: { label: 'حاضر — مكتب', tone: 'text-emerald-600' },
  present_online: { label: 'حاضر — بيت', tone: 'text-emerald-600' },
  absent: { label: 'غياب', tone: 'text-rose-600' },
  leave_planned: { label: 'إجازة', tone: 'text-sky-600' },
  emergency: { label: 'طوارئ', tone: 'text-amber-600' },
  late_extended: { label: 'متأخر ربع ساعة', tone: 'text-amber-600' },
  pending: { label: 'لسه ماتسجّلش', tone: 'text-muted-foreground' },
  off: { label: 'مش يوم شغل', tone: 'text-muted-foreground' },
};

function dayLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return `${DAY_LABELS_AR[businessWeekday(Date.UTC(y, m - 1, d, 12))]} ${d}/${m}`;
}

/** سجل الشهر الجاري يوم بيوم — بيتحمّل بس لما الموظف يفتحه. */
function MyMonthLog() {
  const [data, setData] = useState<MonthLog | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    apiFetch('/api/attendance/my-month')
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as MonthLog;
        if (alive) setData(json);
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);

  if (failed) return <p className="text-xs text-muted-foreground mt-2">متعرفناش نحمّل السجل — حدّث الصفحة وجرّب تاني.</p>;
  if (!data) {
    return (
      <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
        <Loader2 className="h-3 w-3 animate-spin" /> بنحمّل السجل…
      </p>
    );
  }

  const t = data.totals;
  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <span>حضور: <b className="text-emerald-600">{t.present}</b></span>
        <span>غياب: <b className={t.absent > 0 ? 'text-rose-600' : ''}>{t.absent}</b></span>
        <span>أيام تأخير: <b className={t.lateDays > 0 ? 'text-amber-600' : ''}>{t.lateDays}</b></span>
        <span>إجمالي التأخير: <b>{t.lateLabel}</b></span>
      </div>
      <div className="max-h-72 overflow-y-auto rounded-md border divide-y text-xs">
        {data.days.map((d) => {
          const s = LOG_STATUS[d.status] ?? { label: d.status, tone: 'text-muted-foreground' };
          return (
            <div key={d.ymd} className="flex items-start justify-between gap-3 px-2.5 py-1.5">
              <div className="min-w-0">
                <div className="font-medium">{dayLabel(d.ymd)}</div>
                {(d.checkInMs || d.checkOutMs) && (
                  <div className="text-muted-foreground">
                    {d.checkInMs ? `حضور ${formatBusinessTime(d.checkInMs)}` : ''}
                    {d.checkOutMs ? ` · انصراف ${formatBusinessTime(d.checkOutMs)}${d.autoCheckout ? ' (تلقائي)' : ''}` : ''}
                  </div>
                )}
                {d.notes && d.notes.length > 0 && (
                  <div className="text-rose-600">{d.notes.join(' · ')}</div>
                )}
              </div>
              <div className="shrink-0 text-end">
                <div className={s.tone}>{d.excused ? 'معذور' : s.label}</div>
                {d.lateMinutes > 0 && <div className="text-amber-600">متأخر {d.lateMinutes} د</div>}
                {d.earlyLeaveMinutes > 0 && <div className="text-amber-600">انصراف بدري {d.earlyLeaveMinutes} د</div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
